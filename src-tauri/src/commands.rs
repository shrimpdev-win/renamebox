use crate::{model::*, preferences, state::*, win32};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::TryLockError,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

type S<'a> = State<'a, AppState>;

async fn worker<T: Send + 'static>(
    app: AppHandle,
    job: impl FnOnce(&AppHandle, &AppState) -> R<T> + Send + 'static,
) -> R<T> {
    tauri::async_runtime::spawn_blocking(move || job(&app, &app.state::<AppState>()))
        .await
        .map_err(|_| error(ErrorCode::Io))?
}
fn changed(app: &AppHandle, s: &Session) {
    let _ = app.emit_to(
        "main",
        "rename://session-changed",
        serde_json::json!({"sessionId":s.id,"revision":s.catalog.result.revision}),
    );
}
#[tauri::command(async)]
pub fn open_session(st: S<'_>, kind: SessionKind) -> R<SessionOpenResult> {
    let recovery_ids = if kind == SessionKind::Files || st.journal.corrupt()? {
        st.journal.recovery_ids()?
    } else {
        Vec::new()
    };
    let mut core = lock(&st.core)?;
    if core.active_kind.is_some_and(|current| current != kind) {
        core.inspections.clear();
        for session in &mut core.sessions {
            session.plan = None;
        }
    }
    core.active_kind = Some(kind);
    let session = core.open(kind)?;
    Ok(SessionOpenResult {
        session_id: session.id.clone(),
        revision: session.catalog.result.revision,
        recovery_ids,
    })
}
#[tauri::command]
pub fn get_system_locale() -> String {
    win32::get_system_locale()
}
#[tauri::command]
pub async fn pick_paths(app: AppHandle, session_id: Id, kind: PickKind) -> R<Option<Id>> {
    worker(app, move |app, st| {
        if lock(&st.core)?.session(&session_id)?.kind != SessionKind::Files {
            return Err(error(ErrorCode::Forbidden));
        }
        let mut dialog = app.dialog().file();
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        let selected = match kind {
            PickKind::Files => dialog.blocking_pick_files(),
            PickKind::Folder => dialog.blocking_pick_folders(),
        };
        let Some(paths) = selected else {
            return Ok(None);
        };
        let paths = paths
            .into_iter()
            .map(|p| p.into_path().map_err(|_| error(ErrorCode::InvalidInput)))
            .collect::<R<Vec<_>>>()?;
        lock(&st.core)?
            .intake(Some(session_id), paths, false)
            .map(Some)
    })
    .await
}
#[tauri::command(async)]
pub fn pending_intakes(st: S<'_>, session_id: Id) -> R<Vec<Id>> {
    let mut core = lock(&st.core)?;
    let sample = core.session(&session_id)?.kind == SessionKind::Sample;
    Ok(core
        .intakes
        .iter()
        .filter(|i| {
            (i.owner.as_deref() == Some(session_id.as_str()) || (sample && i.dropped))
                && i.pending()
        })
        .map(|i| i.id.clone())
        .collect())
}
async fn intake(app: AppHandle, sid: Id, key: Id, recur: bool, folders: bool) -> R<ScanResult> {
    worker(app, move |a, st| {
        let mut core = lock(&st.core)?;
        let res = core.scan_intake(&sid, &key, recur, folders)?;
        changed(a, core.session(&sid)?);
        Ok(res)
    })
    .await
}
#[tauri::command]
pub async fn scan_paths(
    app: AppHandle,
    session_id: Id,
    intake_id: Id,
    include_subfolders: bool,
) -> R<ScanResult> {
    intake(app, session_id, intake_id, include_subfolders, false).await
}
#[tauri::command]
pub async fn add_folders(
    app: AppHandle,
    session_id: Id,
    intake_id: Id,
    include_subfolders: bool,
) -> R<ScanResult> {
    intake(app, session_id, intake_id, include_subfolders, true).await
}
#[tauri::command]
pub async fn remove_folder(app: AppHandle, session_id: Id, folder_id: Id) -> R<ScanResult> {
    worker(app, move |a, st| {
        let mut core = lock(&st.core)?;
        let s = core.session(&session_id)?;
        let folder = s
            .catalog
            .folders
            .iter()
            .find(|f| f.id == folder_id)
            .ok_or_else(|| error(ErrorCode::NotFound))?;
        let target = Path::new(&folder.display_path);
        let has_root = s.roots.iter().any(|p| p == target);
        let roots: Vec<_> = s
            .roots
            .iter()
            .filter(|p| {
                if has_root {
                    p.as_path() != target
                } else {
                    p.parent() != Some(target)
                }
            })
            .cloned()
            .collect();
        if roots.len() == s.roots.len() {
            return Err(error(ErrorCode::InvalidInput));
        }
        let result = s.replace_roots(roots, s.recursive)?;
        changed(a, s);
        Ok(result)
    })
    .await
}
#[tauri::command]
pub async fn rescan_session(
    app: AppHandle,
    session_id: Id,
    include_subfolders: bool,
) -> R<ScanResult> {
    worker(app, move |a, st| {
        let mut core = lock(&st.core)?;
        let s = core.session(&session_id)?;
        let result = if s.kind == SessionKind::Sample {
            s.catalog.result.clone()
        } else {
            s.replace_roots(s.roots.clone(), include_subfolders)?
        };
        changed(a, s);
        Ok(result)
    })
    .await
}
#[tauri::command(async)]
pub fn list_folders(
    st: S<'_>,
    session_id: Id,
    revision: u32,
    parent_id: Option<Id>,
    offset: u32,
    limit: u32,
) -> R<Vec<FolderNode>> {
    valid_limit(limit)?;
    let mut core = lock(&st.core)?;
    let s = core.session(&session_id)?;
    s.revision(revision)?;
    Ok(s.catalog
        .folders
        .iter()
        .filter(|f| f.parent_id == parent_id)
        .skip(offset as usize)
        .take(limit as usize)
        .cloned()
        .collect())
}
#[tauri::command(async)]
pub fn list_files(
    st: S<'_>,
    session_id: Id,
    revision: u32,
    offset: u32,
    limit: u32,
) -> R<Vec<FileItem>> {
    let mut core = lock(&st.core)?;
    let s = core.session(&session_id)?;
    s.revision(revision)?;
    page(&s.catalog.files, offset, limit)
}
#[tauri::command(async)]
pub fn sync_selection(
    st: S<'_>,
    session_id: Id,
    revision: u32,
    ordered_file_ids: Vec<Id>,
) -> R<SelectionSyncResult> {
    lock(&st.core)?
        .session(&session_id)?
        .select(revision, ordered_file_ids)
}
#[tauri::command]
pub async fn preview_batch(
    app: AppHandle,
    session_id: Id,
    revision: u32,
    selection_revision: u32,
    request_id: Id,
    rules: Vec<RenameRule>,
    conflict_policy: ConflictPolicy,
) -> R<RenameBatchPlan> {
    worker(app, move |_, st| {
        lock(&st.core)?.session(&session_id)?.preview(
            SessionKind::Files,
            revision,
            selection_revision,
            request_id,
            rules,
            conflict_policy,
        )
    })
    .await
}
#[tauri::command]
pub async fn preview_virtual(
    app: AppHandle,
    session_id: Id,
    revision: u32,
    selection_revision: u32,
    request_id: Id,
    rules: Vec<RenameRule>,
    conflict_policy: ConflictPolicy,
) -> R<RenameBatchPlan> {
    worker(app, move |_, st| {
        lock(&st.core)?.session(&session_id)?.preview(
            SessionKind::Sample,
            revision,
            selection_revision,
            request_id,
            rules,
            conflict_policy,
        )
    })
    .await
}
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)] // Frozen IPC arguments are sent as individual keys.
pub fn preview_rows(
    st: S<'_>,
    plan_id: Id,
    status: Option<PreviewStatus>,
    warning: Option<WarningKind>,
    query: Option<String>,
    auto_resolved_only: bool,
    offset: u32,
    limit: u32,
) -> R<PreviewRowsPage> {
    let plan = lock(&st.core)?.plan(&plan_id)?;
    plan.page(status, warning, query, auto_resolved_only, offset, limit)
}
#[tauri::command(async)]
pub fn preview_trace(st: S<'_>, plan_id: Id, file_id: Id) -> R<Vec<TraceStep>> {
    lock(&st.core)?.plan(&plan_id)?.trace(&file_id)
}

fn replay(st: &AppState, operation_id: &str, key: &str) -> R<Option<ExecutionResult>> {
    if let Some((k, r, _)) = lock(&st.core)?.sample.op(operation_id) {
        return if k == key {
            Ok(Some(r.clone()))
        } else {
            Err(error(ErrorCode::InvalidInput))
        };
    }
    st.journal.get()?.replay(operation_id, key)
}
fn operation<T>(st: &AppState, op: &str, action: impl FnOnce() -> R<T>) -> R<T> {
    if op.is_empty() || op.len() > 256 {
        return Err(error(ErrorCode::InvalidInput));
    }
    let _guard = st.writer.try_lock().map_err(|e| match e {
        TryLockError::WouldBlock => error(ErrorCode::Busy),
        TryLockError::Poisoned(_) => error(ErrorCode::Io),
    })?;
    *lock(&st.active)? = Some(Active {
        progress: Progress {
            operation_id: op.into(),
            seq: 0,
            phase: ProgressPhase::Checking,
            completed: 0,
            total: 0,
        },
        last_event: Instant::now(),
        cancelled: false,
        accepts_cancel: true,
    });
    let result = action();
    *lock(&st.active)? = None;
    result
}
fn progress(app: &AppHandle, st: &AppState, p: Progress) {
    if let Ok(mut active) = st.active.lock()
        && let Some(a) = active.as_mut()
    {
        let event = a.progress.phase != p.phase
            || a.last_event.elapsed() >= Duration::from_millis(100)
            || p.phase == ProgressPhase::Finished
            || a.progress.seq == 0;
        a.progress = p.clone();
        if event {
            a.last_event = Instant::now();
            let _ = app.emit_to("main", "rename://progress", p);
        }
    }
}
fn close_cancel_gate(st: &AppState) -> bool {
    let Ok(mut guard) = st.active.lock() else {
        return true;
    };
    let Some(active) = guard.as_mut() else {
        return true;
    };
    active.accepts_cancel = false;
    active.cancelled
}
fn refresh(app: &AppHandle, core: &mut Core, moves: &HashMap<PathBuf, PathBuf>) {
    if let Some(s) = core
        .sessions
        .iter_mut()
        .find(|s| s.kind == SessionKind::Files)
    {
        if s.move_roots(moves).is_err() {
            s.plan = None;
            s.catalog.result.revision += 1;
        }
        changed(app, s);
    }
}
#[tauri::command]
pub async fn execute_batch(
    app: AppHandle,
    plan_id: Id,
    operation_id: Id,
    accept_truncation: bool,
    acknowledged_warnings: Vec<WarningKind>,
) -> R<ExecutionResult> {
    worker(app, move |app, st| {
        operation(st, &operation_id, || {
            st.journal.get()?;
            let mut warnings = acknowledged_warnings.clone();
            warnings.sort();
            warnings.dedup();
            let fingerprint = serde_json::to_string(&(&plan_id, accept_truncation, &warnings))
                .map_err(|_| error(ErrorCode::InvalidInput))?;
            let key = format!("execute:{fingerprint}");
            if let Some(r) = replay(st, &operation_id, &key)? {
                return Ok(r);
            }
            let mut core = lock(&st.core)?;
            let p = core.plan(&plan_id)?;
            if core.active_kind == Some(SessionKind::Sample)
                && core.session(&p.header.session_id)?.kind == SessionKind::Files
            {
                return Err(error(ErrorCode::Forbidden));
            }
            if !p.header.ready
                || (p.truncated && !accept_truncation)
                || [WarningKind::ExtensionChange, WarningKind::LegacyPathLength]
                    .iter()
                    .any(|w| {
                        p.header.warnings.contains_key(w) && !acknowledged_warnings.contains(w)
                    })
            {
                return Err(error(ErrorCode::Conflict));
            }
            let i = core
                .sessions
                .iter()
                .position(|s| s.id == p.header.session_id)
                .ok_or_else(|| error(ErrorCode::StalePlan))?;
            if core.sessions[i].kind == SessionKind::Sample {
                let Core {
                    sessions, sample, ..
                } = &mut *core;
                let result = sample.execute(&mut sessions[i], &p, &operation_id, &key)?;
                changed(app, &sessions[i]);
                return Ok(result);
            }
            let entries: Vec<_> = p.entries().map(|(f, r)| (f.clone(), r.clone())).collect();
            let result = st.journal.get()?.execute_checked(
                &fingerprint,
                &operation_id,
                &entries,
                &p.rules,
                &p.identities,
                &|x| progress(app, st, x),
                &|| close_cancel_gate(st),
            )?;
            let mut moves = HashMap::new();
            if matches!(result.outcome, Outcome::Succeeded | Outcome::Partial) {
                for (f, row) in p.entries() {
                    if row.status == PreviewStatus::Changed
                        && let Some(after) = &row.after
                    {
                        let parent = Path::new(&f.display_parent);
                        moves.insert(parent.join(&f.name), parent.join(after));
                    }
                }
            }
            refresh(app, &mut core, &moves);
            Ok(result)
        })
    })
    .await
}
#[tauri::command(async)]
pub fn inspect_undo(st: S<'_>, batch_id: Id) -> R<UndoInspection> {
    let mut c = lock(&st.core)?;
    if c.active_kind == Some(SessionKind::Sample) && !c.sample.contains(&batch_id) {
        return Err(error(ErrorCode::Forbidden));
    }
    let (summary, rows) = if c.sample.contains(&batch_id) {
        let sess = c
            .sessions
            .iter()
            .find(|s| s.kind == SessionKind::Sample)
            .ok_or_else(|| error(ErrorCode::NotFound))?;
        c.sample.inspect(&batch_id, sess)?
    } else {
        st.journal.get()?.inspect_undo(&batch_id)?
    };
    if c.inspections.len() >= 32 {
        c.inspections.pop_front();
    }
    c.inspections.push_back(Inspection {
        batch: batch_id,
        summary: summary.clone(),
        rows,
    });
    Ok(summary)
}
#[tauri::command(async)]
pub fn undo_check_rows(st: S<'_>, check_id: Id, offset: u32, limit: u32) -> R<Vec<EntryResult>> {
    let c = lock(&st.core)?;
    let check = c
        .inspections
        .iter()
        .find(|c| c.summary.check_id == check_id)
        .ok_or_else(|| error(ErrorCode::StalePlan))?;
    page(&check.rows, offset, limit)
}
#[tauri::command]
pub async fn undo_batch(
    app: AppHandle,
    batch_id: Id,
    check_id: Id,
    operation_id: Id,
    scope: UndoScope,
    acknowledged_warnings: Vec<WarningKind>,
) -> R<ExecutionResult> {
    worker(app, move |app, st| {
        operation(st, &operation_id, || {
            st.journal.get()?;
            let mut warnings = acknowledged_warnings.clone();
            warnings.sort();
            warnings.dedup();
            let key = format!(
                "undo:{}",
                serde_json::to_string(&(&batch_id, &check_id, scope, &warnings))
                    .map_err(|_| error(ErrorCode::InvalidInput))?
            );
            if let Some(r) = replay(st, &operation_id, &key)? {
                return Ok(r);
            }
            let mut c = lock(&st.core)?;
            let check = c
                .inspections
                .iter()
                .find(|c| c.summary.check_id == check_id && c.batch == batch_id)
                .ok_or_else(|| error(ErrorCode::StalePlan))?;
            if check
                .summary
                .warnings
                .iter()
                .any(|w| !acknowledged_warnings.contains(w))
                || (scope == UndoScope::All && check.summary.held != 0)
            {
                return Err(error(ErrorCode::Conflict));
            }
            let approved = check.rows.clone();
            if c.sample.contains(&batch_id) {
                let Core {
                    sessions, sample, ..
                } = &mut *c;
                let session = sessions
                    .iter_mut()
                    .find(|s| s.kind == SessionKind::Sample)
                    .ok_or_else(|| error(ErrorCode::NotFound))?;
                let r = sample.undo(session, &batch_id, &operation_id, &approved, scope, &key)?;
                changed(app, session);
                return Ok(r);
            }
            if c.active_kind == Some(SessionKind::Sample) {
                return Err(error(ErrorCode::Forbidden));
            }
            let result = st.journal.get()?.undo_checked(
                &key,
                &check_id,
                &batch_id,
                &operation_id,
                &approved,
                scope,
                &|p| progress(app, st, p),
                &|| close_cancel_gate(st),
            )?;
            let mut moves = HashMap::new();
            if matches!(result.outcome, Outcome::Succeeded | Outcome::Partial) {
                for row in &approved {
                    if row.undo_state == UndoState::Eligible
                        && let Some(after) = &row.after
                    {
                        let dir = Path::new(&row.display_parent);
                        moves.insert(dir.join(after), dir.join(&row.before));
                    }
                }
            }
            refresh(app, &mut c, &moves);
            Ok(result)
        })
    })
    .await
}
#[tauri::command(async)]
pub fn list_history(st: S<'_>) -> R<Vec<UndoBatchRecord>> {
    let c = lock(&st.core)?;
    if c.active_kind == Some(SessionKind::Sample) {
        return Ok(c.sample.list());
    }
    drop(c);
    st.journal.list_history()
}
#[tauri::command(async)]
pub fn history_rows(st: S<'_>, batch_id: Id, offset: u32, limit: u32) -> R<HistoryRowsPage> {
    valid_limit(limit)?;
    let c = lock(&st.core)?;
    if c.sample.contains(&batch_id) {
        let rows = c.sample.rows(&batch_id)?;
        return Ok(HistoryRowsPage {
            count: rows.len() as u32,
            rows: page(&rows, offset, limit)?,
        });
    }
    drop(c);
    st.journal.get()?.history_rows(&batch_id, offset, limit)
}
#[tauri::command]
pub async fn recover_batch(app: AppHandle, operation_id: Id) -> R<ExecutionResult> {
    worker(app, move |app, st| {
        operation(st, &operation_id, || {
            let mut core = lock(&st.core)?;
            if core.active_kind != Some(SessionKind::Files) {
                return Err(error(ErrorCode::Forbidden));
            }
            let result = st
                .journal
                .get()?
                .recover(&operation_id, &|p| progress(app, st, p))?;
            refresh(app, &mut core, &HashMap::new());
            Ok(result)
        })
    })
    .await
}
#[tauri::command]
pub async fn dismiss_recovery(app: AppHandle, operation_id: Id) -> R<()> {
    worker(app, move |app, st| {
        operation(st, &operation_id, || {
            let mut core = lock(&st.core)?;
            if core.active_kind != Some(SessionKind::Files) {
                return Err(error(ErrorCode::Forbidden));
            }
            st.journal.get()?.dismiss_recovery(&operation_id)?;
            core.inspections.clear();
            refresh(app, &mut core, &HashMap::new());
            Ok(())
        })
    })
    .await
}
#[tauri::command]
pub async fn reset_journal(app: AppHandle) -> R<()> {
    worker(app, move |_, st| {
        let _guard = st.writer.try_lock().map_err(|_| error(ErrorCode::Busy))?;
        st.journal.reset()
    })
    .await
}
#[tauri::command(async)]
pub fn operation_status(st: S<'_>, operation_id: Id) -> R<OperationStatus> {
    if let Some(a) = lock(&st.active)?.as_ref()
        && a.progress.operation_id == operation_id
    {
        return Ok(OperationStatus {
            progress: a.progress.clone(),
            result: None,
        });
    }
    if let Some((_, r, _)) = lock(&st.core)?.sample.op(&operation_id) {
        return Ok(OperationStatus {
            progress: Progress {
                operation_id,
                seq: 1,
                phase: ProgressPhase::Finished,
                completed: r.applied,
                total: r.applied + r.skipped + r.unchanged,
            },
            result: Some(r.clone()),
        });
    }
    st.journal.get()?.operation_status(&operation_id)
}
#[tauri::command(async)]
pub fn operation_rows(st: S<'_>, operation_id: Id, offset: u32, limit: u32) -> R<Vec<EntryResult>> {
    valid_limit(limit)?;
    if let Some((_, _, rows)) = lock(&st.core)?.sample.op(&operation_id) {
        return page(rows, offset, limit);
    }
    st.journal
        .get()?
        .operation_rows(&operation_id, offset, limit)
}
#[tauri::command(async)]
pub fn cancel_check(st: S<'_>, operation_id: Id) -> R<bool> {
    let mut active = lock(&st.active)?;
    if let Some(a) = active.as_mut()
        && a.progress.operation_id == operation_id
        && a.accepts_cancel
        && a.progress.phase == ProgressPhase::Checking
    {
        a.cancelled = true;
        Ok(true)
    } else {
        Ok(false)
    }
}
#[tauri::command(async)]
pub fn list_presets(app: AppHandle, st: S<'_>) -> R<Vec<Preset>> {
    let (items, backup) = preferences::presets_with_backup(&st.dir)?;
    if let Some(path) = backup {
        let language = preferences::settings(&st.dir).unwrap_or_default().language;
        let locale = match language {
            Language::System => win32::get_system_locale().to_ascii_lowercase(),
            Language::Ko => "ko".into(),
            Language::En => "en".into(),
            Language::Zh => "zh".into(),
            Language::Ja => "ja".into(),
        };
        let notice = match locale.split(['-', '_']).next() {
            Some("ko") => "손상된 프리셋 설정 파일을 백업했습니다. 백업 위치",
            Some("zh") => "已备份损坏的预设配置文件。备份位置",
            Some("ja") => "破損したプリセット設定ファイルをバックアップしました。保存場所",
            _ => "The damaged preset settings file was backed up. Backup location",
        };
        app.dialog()
            .message(format!("{notice}\n{}", path.display()))
            .show(|_| {});
    }
    Ok(items)
}
#[tauri::command(async)]
pub fn save_preset(st: S<'_>, preset: Preset) -> R<Preset> {
    preferences::save_preset(&st.dir, preset)
}
#[tauri::command(async)]
pub fn delete_preset(st: S<'_>, id: Id) -> R<()> {
    preferences::delete_preset(&st.dir, &id)
}
#[tauri::command(async)]
pub fn restore_default_presets(st: S<'_>) -> R<Vec<Preset>> {
    preferences::restore_default_presets(&st.dir)
}
#[tauri::command(async)]
pub fn get_settings(st: S<'_>) -> R<AppSettings> {
    preferences::settings(&st.dir)
}
#[tauri::command(async)]
pub fn save_settings(st: S<'_>, settings: AppSettings) -> R<AppSettings> {
    let mut core = lock(&st.core)?;
    let saved = preferences::save_settings(&st.dir, settings)?;
    for session in &mut core.sessions {
        if session
            .plan
            .as_ref()
            .is_some_and(|plan| plan.header.conflict_policy != saved.conflict_policy)
        {
            session.plan = None;
        }
    }
    Ok(saved)
}
