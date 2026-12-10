pub mod health;
use crate::model::*;
use crate::storage::executor::{self, DirectoryNames, Route, Stamp, checked_path, io_error, key};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, AppError>;
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn id() -> String {
    Uuid::new_v4().to_string()
}
fn database(e: impl std::fmt::Display) -> AppError {
    AppError::simple(ErrorCode::JournalUnavailable).with_param("detail", e.to_string())
}
fn encode<T: Serialize>(v: &T) -> Result<Vec<u8>> {
    serde_json::to_vec(v).map_err(database)
}
fn decode<T: DeserializeOwned>(v: Vec<u8>) -> Result<T> {
    serde_json::from_slice(&v).map_err(database)
}
fn missing() -> AppError {
    AppError::simple(ErrorCode::NotFound)
}
fn conflict() -> AppError {
    AppError::simple(ErrorCode::Conflict)
}

#[derive(Clone, Serialize, Deserialize)]
struct StoredRow {
    entry: EntryResult,
    stamp: Option<Stamp>,
}

enum SourceCheck {
    Ready(Stamp),
    Rejected(EntryReason),
}

fn inspect_source(
    file: &FileItem,
    path: &Path,
    expected_ids: &HashMap<Id, u64>,
) -> Result<SourceCheck> {
    let stale = || AppError::simple(ErrorCode::StalePlan).with_file(&file.id);
    if let Err(notice) = crate::storage::scanner::validate_ancestry(path) {
        if notice != ScanNoticeReason::Unreadable {
            return Err(AppError::simple(ErrorCode::Forbidden).with_file(&file.id));
        }
        if let Err(err) = fs::symlink_metadata(path) {
            if err.kind() == std::io::ErrorKind::NotFound {
                return Err(stale());
            }
            return Ok(SourceCheck::Rejected(executor::reason(&err)));
        }
        return Ok(SourceCheck::Rejected(EntryReason::AccessDenied));
    }
    if let Err(why) = crate::win32::rename_access(path) {
        if why == ConflictKind::SourceMissing {
            return Err(stale());
        }
        return Ok(SourceCheck::Rejected(why.into()));
    }
    if file.storage == Storage::Ntfs && crate::win32::file_info(path).is_some_and(|i| i.links > 1) {
        return Ok(SourceCheck::Rejected(EntryReason::UnsupportedEntry));
    }
    let mark = match Stamp::read(path, file.storage) {
        Ok(mark) => mark,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(stale()),
        Err(e) => return Ok(SourceCheck::Rejected(executor::reason(&e))),
    };
    if file.storage == Storage::Ntfs
        && (mark.file_id.is_none() || mark.file_id.as_ref() != expected_ids.get(&file.id))
        || file.size_bytes != mark.size.to_string()
        || file
            .modified_at_ms
            .is_some_and(|ms| ms != mark.modified_ns.div_euclid(1_000_000))
    {
        return Err(stale());
    }
    Ok(SourceCheck::Ready(mark))
}
#[derive(Clone, Serialize, Deserialize)]
struct Batch {
    header: UndoBatchRecord,
    rows: Vec<StoredRow>,
}
#[derive(Serialize, Deserialize)]
struct Intent {
    operation: String,
    key: String,
    backward: bool,
    routes: Vec<Route>,
    batch: Batch,
    report: Vec<EntryResult>,
    #[serde(default)]
    failure: Option<(String, EntryReason)>,
    #[serde(default)]
    logs_places: bool,
}

#[derive(Clone)]
pub struct Journal {
    path: PathBuf,
    inspections: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<ObservedFiles>>>,
}

struct ObservedFiles {
    check_id: String,
    batch_id: String,
    stamps: HashMap<String, Stamp>,
}

impl Journal {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(io_error)?;
        }
        let journal = Self {
            path: path.to_owned(),
            inspections: Default::default(),
        };
        let conn = journal.connect()?;
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(database)?;
        if version > 1 {
            return Err(database("unknown journal version"));
        }
        conn.execute_batch("PRAGMA journal_mode=WAL;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY, data BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY, batch TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
          fingerprint TEXT NOT NULL, intent BLOB, result BLOB, rows BLOB);
        CREATE INDEX IF NOT EXISTS ops_batch ON operations(batch);
        PRAGMA user_version=1; COMMIT;").map_err(database)?;
        Ok(journal)
    }

    fn connect(&self) -> Result<Connection> {
        let db = Connection::open(&self.path).map_err(database)?;
        db.execute_batch("PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;")
            .map_err(database)?;
        Ok(db)
    }

    // A second SQLite locking file holds the writer lease across OS moves and
    // independent durable commits to the journal. Process death releases it.
    fn writer(&self) -> Result<Connection> {
        let db = Connection::open(self.path.with_extension("writer.sqlite")).map_err(database)?;
        db.busy_timeout(Duration::ZERO).map_err(database)?;
        db.execute_batch("BEGIN IMMEDIATE").map_err(|e| {
            if matches!(
                e.sqlite_error_code(),
                Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
            ) {
                AppError::simple(ErrorCode::Busy)
            } else {
                database(e)
            }
        })?;
        Ok(db)
    }

    fn batch(&self, id: &str) -> Result<Batch> {
        let bytes = self
            .connect()?
            .query_row("SELECT data FROM batches WHERE id=?1", [id], |r| r.get(0))
            .optional()
            .map_err(database)?
            .ok_or_else(missing)?;
        decode(bytes)
    }

    pub fn list_history(&self) -> Result<Vec<UndoBatchRecord>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare("SELECT CAST(json_extract(CAST(data AS TEXT), '$.header') AS BLOB) FROM batches ORDER BY rowid DESC")
            .map_err(database)?;
        stmt.query_map([], |r| r.get(0))
            .map_err(database)?
            .map(|r| decode(r.map_err(database)?))
            .collect()
    }

    pub fn history_rows(&self, batch_id: &str, offset: u32, limit: u32) -> Result<HistoryRowsPage> {
        let mut db = self.connect()?;
        let tx = db.transaction().map_err(database)?;
        let count = tx
            .query_row(
                "SELECT json_array_length(CAST(data AS TEXT),'$.rows') FROM batches WHERE id=?1",
                [batch_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(database)?
            .ok_or_else(missing)?;
        let mut stmt = tx
            .prepare(
                "SELECT CAST(json_extract(row.value,'$.entry') AS BLOB)
             FROM batches b,json_each(CAST(b.data AS TEXT),'$.rows') row
             WHERE b.id=?1 ORDER BY row.key LIMIT ?2 OFFSET ?3",
            )
            .map_err(database)?;
        let rows = stmt
            .query_map(params![batch_id, limit, offset], |row| row.get(0))
            .map_err(database)?
            .map(|item| decode(item.map_err(database)?))
            .collect::<Result<_>>()?;
        Ok(HistoryRowsPage { count, rows })
    }

    pub fn recovery_ids(&self) -> Result<Vec<Id>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare("SELECT id FROM operations WHERE intent IS NOT NULL ORDER BY rowid")
            .map_err(database)?;
        stmt.query_map([], |r| r.get(0))
            .map_err(database)?
            .collect::<rusqlite::Result<_>>()
            .map_err(database)
    }

    pub fn replay(&self, operation_id: &str, request_key: &str) -> Result<Option<ExecutionResult>> {
        let found = self
            .connect()?
            .query_row(
                "SELECT fingerprint,result FROM operations WHERE id=?1",
                [operation_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<Vec<u8>>>(1)?)),
            )
            .optional()
            .map_err(database)?;
        match found {
            None => Ok(None),
            Some((key, _)) if key != request_key => Err(AppError::simple(ErrorCode::InvalidInput)),
            Some((_, Some(result))) => Ok(Some(decode(result)?)),
            Some((_, None)) => Err(AppError::simple(ErrorCode::RecoveryRequired)),
        }
    }

    pub fn operation_status(&self, operation_id: &str) -> Result<OperationStatus> {
        let bytes = self
            .connect()?
            .query_row(
                "SELECT result FROM operations WHERE id=?1",
                [operation_id],
                |r| r.get::<_, Option<Vec<u8>>>(0),
            )
            .optional()
            .map_err(database)?
            .ok_or_else(missing)?;
        let result: Option<ExecutionResult> = bytes.map(decode).transpose()?;
        let count = result
            .as_ref()
            .map_or(0, |r| r.applied + r.skipped + r.unchanged + r.unresolved);
        Ok(OperationStatus {
            progress: Progress {
                operation_id: operation_id.into(),
                seq: 0,
                phase: if result.is_some() {
                    ProgressPhase::Finished
                } else {
                    ProgressPhase::Recovering
                },
                completed: count,
                total: count,
            },
            result,
        })
    }

    pub fn operation_rows(&self, id: &str, offset: u32, limit: u32) -> Result<Vec<EntryResult>> {
        let db = self.connect()?;
        let (rows, intent) = db
            .query_row(
                "SELECT rows,intent FROM operations WHERE id=?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, Option<Vec<u8>>>(0)?,
                        r.get::<_, Option<Vec<u8>>>(1)?,
                    ))
                },
            )
            .optional()
            .map_err(database)?
            .ok_or_else(missing)?;
        let entries: Vec<EntryResult> = if let Some(bytes) = rows {
            decode(bytes)?
        } else {
            let pending: Intent = decode(intent.ok_or_else(missing)?)?;
            let planned: HashSet<_> = pending.routes.iter().map(|r| r.id.as_str()).collect();
            pending
                .report
                .into_iter()
                .map(|mut r| {
                    if planned.contains(r.entry_id.as_str())
                        || (!pending.backward && r.status == EntryStatus::Applied)
                    {
                        r.status = EntryStatus::Unresolved;
                        r.undo_state = UndoState::Held;
                        r.reason = None;
                    }
                    r
                })
                .collect()
        };
        Ok(entries
            .into_iter()
            .skip(offset as usize)
            .take(limit as usize)
            .collect())
    }

    fn check_ready(&self) -> Result<()> {
        if self.recovery_ids()?.is_empty() {
            Ok(())
        } else {
            Err(AppError::simple(ErrorCode::RecoveryRequired))
        }
    }

    pub fn execute(
        &self,
        plan_id: &str,
        operation_id: &str,
        rows: &[(FileItem, PreviewRow)],
        rules: &[RenameRule],
        progress: &dyn Fn(Progress),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ExecutionResult> {
        let ids = rows
            .iter()
            .filter(|(f, r)| f.storage == Storage::Ntfs && r.status == PreviewStatus::Changed)
            .filter_map(|(f, _)| {
                crate::win32::file_id(&Path::new(&f.display_parent).join(&f.name))
                    .map(|id| (f.id.clone(), id))
            })
            .collect();
        self.execute_checked(
            plan_id,
            operation_id,
            rows,
            rules,
            &ids,
            progress,
            cancelled,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn execute_checked(
        &self,
        plan_id: &str,
        operation_id: &str,
        rows: &[(FileItem, PreviewRow)],
        rules: &[RenameRule],
        expected_ids: &HashMap<Id, u64>,
        progress: &dyn Fn(Progress),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ExecutionResult> {
        let _lease = self.writer()?;
        let request_key = format!("execute:{plan_id}");
        if let Some(previous) = self.replay(operation_id, &request_key)? {
            return Ok(previous);
        }
        self.check_ready()?;
        let batch_id = id();
        let mut entries = Vec::new();
        let mut routes = Vec::new();
        let mut failure = None;
        let mut parents = std::collections::BTreeSet::new();
        progress(Progress {
            operation_id: operation_id.into(),
            seq: 0,
            phase: ProgressPhase::Checking,
            completed: 0,
            total: rows.len() as u32,
        });
        for (file, row) in rows {
            let (status, reason) = match row.status {
                PreviewStatus::Changed => (EntryStatus::Applied, None),
                PreviewStatus::Unchanged => (EntryStatus::Unchanged, None),
                PreviewStatus::Skipped | PreviewStatus::Blocked => (
                    EntryStatus::Skipped,
                    row.conflicts.first().copied().map(Into::into),
                ),
                PreviewStatus::Pending => return Err(AppError::simple(ErrorCode::StalePlan)),
            };
            let entry = EntryResult {
                entry_id: id(),
                file_id: Some(file.id.clone()),
                before: row.before.clone(),
                after: row.after.clone(),
                display_parent: file.display_parent.clone(),
                status,
                reason,
                warnings: row.warnings.clone(),
                auto_resolved: row.auto_resolved.clone(),
                undo_state: if status == EntryStatus::Applied {
                    UndoState::Eligible
                } else {
                    UndoState::Ineligible
                },
            };
            parents.insert(file.display_parent.clone());
            let mut stamp = None;
            if status == EntryStatus::Applied && failure.is_none() {
                if file.name != row.before || file.id != row.file_id {
                    return Err(AppError::simple(ErrorCode::StalePlan));
                }
                let source = checked_path(&file.display_parent, &file.name)?;
                let target = checked_path(
                    &file.display_parent,
                    row.after.as_deref().ok_or_else(conflict)?,
                )?;
                match inspect_source(file, &source, expected_ids)? {
                    SourceCheck::Rejected(why) => failure = Some((entry.entry_id.clone(), why)),
                    SourceCheck::Ready(mark) => {
                        stamp = Some(mark.clone());
                        routes.push(Route {
                            id: entry.entry_id.clone(),
                            source,
                            target,
                            temp: None,
                            stamp: mark,
                        });
                    }
                }
            }
            entries.push(StoredRow { entry, stamp });
        }
        if failure.is_some() {
            routes.clear();
        } else if routes.is_empty() {
            return Err(conflict());
        }
        executor::prepare(&mut routes)?;
        let report = entries.iter().map(|r| r.entry.clone()).collect();
        let intent = Intent {
            operation: operation_id.into(),
            key: request_key,
            backward: false,
            routes,
            batch: Batch {
                header: UndoBatchRecord {
                    batch_id,
                    display_parents: parents.into_iter().collect(),
                    rules_snapshot: rules.to_vec(),
                    started_at_ms: now(),
                    completed_at_ms: None,
                    state: BatchState::InProgress,
                    applied: 0,
                    undone: 0,
                    remaining: 0,
                },
                rows: entries,
            },
            report,
            failure,
            logs_places: true,
        };
        self.run(intent, progress, cancelled)
    }

    fn later_sources(&self, batch_id: &str) -> Result<HashSet<String>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare("SELECT data FROM batches WHERE rowid>(SELECT rowid FROM batches WHERE id=?1)")
            .map_err(database)?;
        let mut later = HashSet::new();
        for result in stmt.query_map([batch_id], |r| r.get(0)).map_err(database)? {
            for row in decode::<Batch>(result.map_err(database)?)?.rows {
                let entry = row.entry;
                if entry.status == EntryStatus::Applied && entry.undo_state != UndoState::Undone {
                    later.insert(key(&checked_path(&entry.display_parent, &entry.before)?));
                    if let Some(after) = entry.after {
                        later.insert(key(&checked_path(&entry.display_parent, &after)?));
                    }
                }
            }
        }
        Ok(later)
    }

    fn inspect(&self, batch: &Batch) -> Result<(Vec<EntryResult>, HashMap<String, Stamp>)> {
        let mut stamps = HashMap::new();
        let later = self.later_sources(&batch.header.batch_id)?;
        let mut rows = Vec::with_capacity(batch.rows.len());
        let mut dirs = DirectoryNames::new();
        let mut sources = HashMap::new();
        let mut targets = HashMap::new();
        for stored in &batch.rows {
            let mut row = stored.entry.clone();
            if row.status == EntryStatus::Applied && row.undo_state != UndoState::Undone {
                let mark = stored
                    .stamp
                    .as_ref()
                    .ok_or_else(|| database("missing snapshot"))?;
                let src = checked_path(
                    &row.display_parent,
                    row.after.as_deref().ok_or_else(conflict)?,
                )?;
                let dst = checked_path(&row.display_parent, &row.before)?;
                let idx = rows.len();
                sources.insert(key(&src), idx);
                targets.insert(idx, dst);
                row.warnings.clear();
                row.reason = if later.contains(&key(&src)) {
                    Some(EntryReason::LaterBatch)
                } else {
                    match Stamp::read(&src, mark.storage) {
                        Ok(current) if !current.same_directory(mark) => {
                            Some(EntryReason::SourceChanged)
                        }
                        Ok(current) => {
                            if current != *mark {
                                row.warnings.push(WarningKind::ModifiedContent);
                            }
                            stamps.insert(row.entry_id.clone(), current);
                            match dirs.matching(&src) {
                                Ok(paths)
                                    if paths.len() == 1
                                        && paths[0].as_os_str() == src.as_os_str() =>
                                {
                                    None
                                }
                                _ => Some(EntryReason::SourceChanged),
                            }
                        }
                        Err(e) => Some(match e.kind() {
                            std::io::ErrorKind::NotFound => EntryReason::SourceMissing,
                            std::io::ErrorKind::PermissionDenied => EntryReason::AccessDenied,
                            _ => EntryReason::Io,
                        }),
                    }
                };
                row.undo_state = if row.reason.is_some() {
                    UndoState::Held
                } else {
                    UndoState::Eligible
                };
            }
            rows.push(row);
        }
        let mut dependents: HashMap<usize, Vec<usize>> = HashMap::new();
        for (i, dst) in targets {
            if let Some(&owner) = sources.get(&key(&dst)) {
                if owner != i {
                    dependents.entry(owner).or_default().push(i);
                }
            } else if rows[i].undo_state == UndoState::Eligible {
                let occupied = dirs.matching(&dst).map(|p| !p.is_empty()).unwrap_or(true)
                    || fs::symlink_metadata(&dst).is_ok();
                if occupied {
                    rows[i].undo_state = UndoState::Held;
                    rows[i].reason = Some(EntryReason::TargetOccupied);
                }
            }
        }
        let mut held: Vec<_> = rows
            .iter()
            .enumerate()
            .filter_map(|(i, r)| (r.undo_state == UndoState::Held).then_some(i))
            .collect();
        while let Some(i) = held.pop() {
            for &other in dependents.get(&i).into_iter().flatten() {
                if rows[other].undo_state == UndoState::Eligible {
                    rows[other].undo_state = UndoState::Held;
                    rows[other].reason = Some(EntryReason::Dependency);
                    held.push(other);
                }
            }
        }
        Ok((rows, stamps))
    }

    pub fn inspect_undo(&self, batch_id: &str) -> Result<(UndoInspection, Vec<EntryResult>)> {
        self.check_ready()?;
        let (rows, stamps) = self.inspect(&self.batch(batch_id)?)?;
        let inspection = UndoInspection {
            check_id: id(),
            eligible: rows
                .iter()
                .filter(|r| r.undo_state == UndoState::Eligible)
                .count() as u32,
            held: rows
                .iter()
                .filter(|r| r.undo_state == UndoState::Held)
                .count() as u32,
            warnings: if rows.iter().any(|r| {
                r.undo_state == UndoState::Eligible
                    && r.warnings.contains(&WarningKind::ModifiedContent)
            }) {
                vec![WarningKind::ModifiedContent]
            } else {
                vec![]
            },
        };
        let mut cache = self.inspections.lock().map_err(database)?;
        if cache.len() == 32 {
            cache.pop_front();
        }
        cache.push_back(ObservedFiles {
            check_id: inspection.check_id.clone(),
            batch_id: batch_id.into(),
            stamps,
        });
        Ok((inspection, rows))
    }

    pub fn undo(
        &self,
        batch_id: &str,
        operation_id: &str,
        approved: &[EntryResult],
        scope: UndoScope,
        progress: &dyn Fn(Progress),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ExecutionResult> {
        let request_key = format!(
            "undo:{batch_id}:{}",
            if scope == UndoScope::All {
                "all"
            } else {
                "eligible"
            }
        );
        self.undo_with_key(
            &request_key,
            batch_id,
            operation_id,
            approved,
            scope,
            progress,
            cancelled,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn undo_with_key(
        &self,
        request_key: &str,
        batch_id: &str,
        operation_id: &str,
        approved: &[EntryResult],
        scope: UndoScope,
        progress: &dyn Fn(Progress),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ExecutionResult> {
        self.undo_checked(
            request_key,
            "",
            batch_id,
            operation_id,
            approved,
            scope,
            progress,
            cancelled,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn undo_checked(
        &self,
        request_key: &str,
        check_id: &str,
        batch_id: &str,
        operation_id: &str,
        approved: &[EntryResult],
        scope: UndoScope,
        progress: &dyn Fn(Progress),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ExecutionResult> {
        let _lease = self.writer()?;
        if let Some(result) = self.replay(operation_id, request_key)? {
            return Ok(result);
        }
        self.check_ready()?;
        let batch = self.batch(batch_id)?;
        let (rows, stamps) = self.inspect(&batch)?;
        if !check_id.is_empty() {
            let cache = self.inspections.lock().map_err(database)?;
            let check = cache
                .iter()
                .find(|c| c.check_id == check_id && c.batch_id == batch_id)
                .ok_or_else(|| AppError::simple(ErrorCode::StalePlan))?;
            if approved
                .iter()
                .filter(|r| r.undo_state == UndoState::Eligible)
                .any(|r| check.stamps.get(&r.entry_id) != stamps.get(&r.entry_id))
            {
                return Err(AppError::simple(ErrorCode::StalePlan));
            }
        }
        let allowed: HashMap<_, _> = approved
            .iter()
            .filter(|r| r.undo_state == UndoState::Eligible)
            .map(|r| (&r.entry_id, r))
            .collect();
        if allowed.is_empty()
            || (scope == UndoScope::All && rows.iter().any(|r| r.undo_state == UndoState::Held))
        {
            return Err(conflict());
        }
        let mut routes = vec![];
        for row in &rows {
            if let Some(prior) = allowed.get(&row.entry_id) {
                if row.undo_state != UndoState::Eligible || prior.warnings != row.warnings {
                    return Err(AppError::simple(ErrorCode::StalePlan));
                }
                let source = checked_path(
                    &row.display_parent,
                    row.after.as_deref().ok_or_else(conflict)?,
                )?;
                let target = checked_path(&row.display_parent, &row.before)?;
                let stamp = stamps.get(&row.entry_id).ok_or_else(conflict)?.clone();
                routes.push(Route {
                    id: row.entry_id.clone(),
                    source,
                    target,
                    temp: None,
                    stamp,
                });
            }
        }
        if routes.len() != allowed.len() {
            return Err(AppError::simple(ErrorCode::StalePlan));
        }
        executor::prepare(&mut routes)?;
        let intent = Intent {
            operation: operation_id.into(),
            key: request_key.to_owned(),
            backward: true,
            routes,
            batch,
            report: rows,
            failure: None,
            logs_places: true,
        };
        self.run(intent, progress, cancelled)
    }

    fn save_intent(&self, intent: &Intent) -> Result<()> {
        let mut db = self.connect()?;
        let tx = db.transaction().map_err(database)?;
        let mut pending = intent.batch.clone();
        pending.header.state = BatchState::InProgress;
        if !intent.backward {
            for r in &mut pending.rows {
                if r.entry.status == EntryStatus::Applied {
                    r.entry.status = EntryStatus::Unresolved;
                    r.entry.undo_state = UndoState::Ineligible;
                }
            }
        }
        tx.execute("INSERT INTO batches(id,data) VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
            params![pending.header.batch_id,encode(&pending)?]).map_err(database)?;
        tx.execute(
            "INSERT INTO operations(id,batch,fingerprint,intent) VALUES (?1,?2,?3,?4)",
            params![
                intent.operation,
                pending.header.batch_id,
                intent.key,
                encode(intent)?
            ],
        )
        .map_err(database)?;
        tx.commit().map_err(database)
    }

    // The complete intent is durable before any move. Position hints let us
    // recognize an atomic editor replacement after an interrupted publication.
    fn position_db(&self) -> Result<Connection> {
        let db = self.connect()?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS confirmed_places(
            operation TEXT NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
            entry TEXT NOT NULL, place BLOB NOT NULL, PRIMARY KEY(operation,entry)) WITHOUT ROWID;
            PRAGMA synchronous=NORMAL;",
        )
        .map_err(database)?;
        Ok(db)
    }

    fn positions(db: &Connection, op: &str) -> Result<HashMap<String, executor::Position>> {
        let mut stmt = db
            .prepare("SELECT entry,place FROM confirmed_places WHERE operation=?1")
            .map_err(database)?;
        stmt.query_map([op], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(database)?
            .map(|r| {
                let (id, bytes) = r.map_err(database)?;
                Ok((id, decode(bytes)?))
            })
            .collect()
    }

    fn set_position(
        db: &Connection,
        op: &str,
        entry: &str,
        place: executor::Position,
    ) -> Result<()> {
        db.prepare_cached(
            "INSERT INTO confirmed_places(operation,entry,place) VALUES(?1,?2,?3)
          ON CONFLICT(operation,entry) DO UPDATE SET place=excluded.place",
        )
        .map_err(database)?
        .execute(params![op, entry, encode(&place)?])
        .map_err(database)?;
        Ok(())
    }

    fn prune(db: &Connection) -> Result<()> {
        // Keep operational diagnostics separately so a failed or cancelled
        // run can never evict an otherwise available Undo. Active intents are exempt.
        db.execute(
            "DELETE FROM batches WHERE id IN (
            SELECT id FROM (
                SELECT b.id, row_number() OVER (
                  PARTITION BY (json_extract(CAST(b.data AS TEXT),'$.header.applied')>0)
                  ORDER BY b.rowid DESC) AS n
                FROM batches b WHERE NOT EXISTS (
                    SELECT 1 FROM operations o WHERE o.batch=b.id AND o.intent IS NOT NULL)
            ) WHERE n>50)",
            [],
        )
        .map_err(database)?;
        Ok(())
    }

    pub fn dismiss_recovery(&self, operation_id: &str) -> Result<()> {
        let _lease = self.writer()?;
        let mut db = self.connect()?;
        let tx = db.transaction().map_err(database)?;
        let (pending, bytes) = tx
            .query_row(
                "SELECT intent IS NOT NULL,result FROM operations WHERE id=?1",
                [operation_id],
                |r| Ok((r.get::<_, bool>(0)?, r.get::<_, Option<Vec<u8>>>(1)?)),
            )
            .optional()
            .map_err(database)?
            .ok_or_else(missing)?;
        let mut result: ExecutionResult = decode(bytes.ok_or_else(conflict)?)?;
        if !pending && result.outcome == Outcome::Partial && result.unresolved > 0 {
            return Ok(());
        }
        if !pending || result.outcome != Outcome::RecoveryRequired {
            return Err(conflict());
        }
        let bytes = tx
            .query_row(
                "SELECT data FROM batches WHERE id=?1",
                [&result.batch_id],
                |r| r.get(0),
            )
            .map_err(database)?;
        let mut batch: Batch = decode(bytes)?;
        batch.header.state = BatchState::Partial;
        batch.header.completed_at_ms = Some(now());
        result.outcome = Outcome::Partial;
        tx.execute(
            "UPDATE batches SET data=?1 WHERE id=?2",
            params![encode(&batch)?, result.batch_id],
        )
        .map_err(database)?;
        tx.execute(
            "UPDATE operations SET intent=NULL,result=?1 WHERE id=?2",
            params![encode(&result)?, operation_id],
        )
        .map_err(database)?;
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='confirmed_places')",[],|r|r.get::<_,bool>(0)).map_err(database)? {
            tx.execute("DELETE FROM confirmed_places WHERE operation=?1",[operation_id]).map_err(database)?;
        }
        Self::prune(&tx)?;
        tx.commit().map_err(database)
    }

    fn run(
        &self,
        mut intent: Intent,
        progress: &dyn Fn(Progress),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ExecutionResult> {
        self.save_intent(&intent)?;
        let db = self.position_db()?;
        let operation = intent.operation.clone();
        let mut checkpoint =
            |id: &str, place| Self::set_position(&db, &intent.operation, id, place);
        let mut seq = 1;
        let total = intent.routes.len() as u32;
        let mut event = |phase, completed| {
            progress(Progress {
                operation_id: operation.clone(),
                seq,
                phase,
                completed,
                total,
            });
            seq += 1;
        };
        event(ProgressPhase::Checking, 0);
        let mut restoration = executor::Restoration::default();
        let outcome = if cancelled() {
            Outcome::Cancelled
        } else if intent.failure.is_some() {
            Outcome::RolledBack
        } else if let Some(failure) =
            executor::forward(&intent.routes, &mut checkpoint, &mut event)?
        {
            intent.failure = Some(failure.clone());
            db.execute(
                "UPDATE operations SET intent=?1 WHERE id=?2",
                params![encode(&intent)?, intent.operation],
            )
            .map_err(database)?;
            let positions = Self::positions(&db, &intent.operation)?;
            // A definitive local rejection did not move the failing entry or
            // any unattempted entries. A transport error can be ambiguous.
            let rollback: Vec<_> = intent
                .routes
                .iter()
                .filter(|r| {
                    positions.get(&r.id).is_some_and(|p| {
                        !matches!(p, executor::Position::Settled(executor::Place::Source))
                    }) || (r.id == failure.0 && failure.1 == EntryReason::Io)
                })
                .cloned()
                .collect();
            restoration =
                executor::restore(&rollback, &positions, false, &mut checkpoint, &mut event)?;
            if restoration.held.is_empty() {
                Outcome::RolledBack
            } else {
                Outcome::RecoveryRequired
            }
        } else if intent
            .report
            .iter()
            .any(|r| r.status == EntryStatus::Skipped || r.undo_state == UndoState::Held)
        {
            Outcome::Partial
        } else {
            Outcome::Succeeded
        };
        let result = self.finish(&mut intent, outcome, &restoration)?;
        event(ProgressPhase::Finished, result.applied);
        Ok(result)
    }

    fn finish(
        &self,
        intent: &mut Intent,
        outcome: Outcome,
        restored: &executor::Restoration,
    ) -> Result<ExecutionResult> {
        let unresolved = &restored.held;
        for row in &mut intent.report {
            if restored.modified.contains(&row.entry_id)
                && !row.warnings.contains(&WarningKind::ModifiedContent)
            {
                row.warnings.push(WarningKind::ModifiedContent);
            }
        }
        let moved: HashSet<_> = intent.routes.iter().map(|r| r.id.as_str()).collect();
        let success = matches!(outcome, Outcome::Succeeded | Outcome::Partial);
        let mut batch = intent.batch.clone();
        let mut report = intent.report.clone();
        for (stored, entry) in batch.rows.iter_mut().zip(&mut report) {
            if moved.contains(entry.entry_id.as_str())
                || (!intent.backward
                    && intent.routes.is_empty()
                    && intent.failure.is_some()
                    && entry.status == EntryStatus::Applied)
            {
                if let Some(&reason) = unresolved.get(&entry.entry_id) {
                    entry.status = EntryStatus::Unresolved;
                    entry.reason = Some(reason);
                    entry.undo_state = UndoState::Held;
                } else if !success {
                    entry.status = EntryStatus::Skipped;
                    entry.reason = Some(if outcome == Outcome::Cancelled {
                        EntryReason::Cancelled
                    } else if let Some((id, reason)) = &intent.failure
                        && id == &entry.entry_id
                    {
                        *reason
                    } else if restored.touched.contains(&entry.entry_id) {
                        EntryReason::Rollback
                    } else {
                        EntryReason::Dependency
                    });
                    entry.undo_state = UndoState::Ineligible;
                } else if intent.backward {
                    entry.undo_state = UndoState::Undone;
                }
                if !intent.backward || (success || unresolved.contains_key(&entry.entry_id)) {
                    stored.entry = entry.clone();
                }
            } else if intent.backward {
                if entry.undo_state == UndoState::Held {
                    stored.entry.undo_state = UndoState::Held;
                    stored.entry.reason = entry.reason;
                    entry.status = EntryStatus::Skipped;
                } else if entry.status == EntryStatus::Applied {
                    entry.status = EntryStatus::Unchanged;
                }
            }
        }
        let undo_count = batch
            .rows
            .iter()
            .filter(|r| r.entry.undo_state == UndoState::Undone)
            .count() as u32;
        let count = batch
            .rows
            .iter()
            .filter(|r| r.entry.status == EntryStatus::Applied)
            .count() as u32;
        batch.header.applied = count;
        batch.header.undone = undo_count;
        batch.header.remaining = count.saturating_sub(undo_count);
        batch.header.completed_at_ms = Some(now());
        batch.header.state = if !unresolved.is_empty() {
            BatchState::RecoveryRequired
        } else if intent.backward && batch.header.remaining == 0 {
            BatchState::Undone
        } else if outcome == Outcome::Partial || (intent.backward && undo_count > 0) {
            BatchState::Partial
        } else if intent.backward && !success {
            intent.batch.header.state
        } else {
            BatchState::Completed
        };
        let result = ExecutionResult {
            operation_id: intent.operation.clone(),
            batch_id: batch.header.batch_id.clone(),
            outcome,
            applied: if success { moved.len() as u32 } else { 0 },
            unchanged: report
                .iter()
                .filter(|r| r.status == EntryStatus::Unchanged)
                .count() as u32,
            skipped: report
                .iter()
                .filter(|r| r.status == EntryStatus::Skipped)
                .count() as u32,
            unresolved: unresolved.len() as u32,
        };
        let mut db = self.connect()?;
        let tx = db.transaction().map_err(database)?;
        tx.execute(
            "UPDATE batches SET data=?1 WHERE id=?2",
            params![encode(&batch)?, batch.header.batch_id],
        )
        .map_err(database)?;
        tx.execute(
            "UPDATE operations SET result=?1, rows=?2, intent=?3 WHERE id=?4",
            params![
                encode(&result)?,
                encode(&report)?,
                (!unresolved.is_empty())
                    .then(|| encode(intent))
                    .transpose()?,
                intent.operation
            ],
        )
        .map_err(database)?;
        if unresolved.is_empty() {
            tx.execute(
                "DELETE FROM confirmed_places WHERE operation=?1",
                [&intent.operation],
            )
            .map_err(database)?;
        }
        Self::prune(&tx)?;
        tx.commit().map_err(database)?;
        Ok(result)
    }

    pub fn recover(
        &self,
        operation_id: &str,
        progress: &dyn Fn(Progress),
    ) -> Result<ExecutionResult> {
        let _lease = self.writer()?;
        let db = self.connect()?;
        let (bytes, result) = db
            .query_row(
                "SELECT intent,result FROM operations WHERE id=?1",
                [operation_id],
                |r| {
                    Ok((
                        r.get::<_, Option<Vec<u8>>>(0)?,
                        r.get::<_, Option<Vec<u8>>>(1)?,
                    ))
                },
            )
            .optional()
            .map_err(database)?
            .ok_or_else(missing)?;
        let Some(bytes) = bytes else {
            return result.map(decode).transpose()?.ok_or_else(missing);
        };
        let mut intent: Intent = decode(bytes)?;
        let total = intent.routes.len() as u32;
        let positions_db = self.position_db()?;
        let positions = Self::positions(&positions_db, operation_id)?;
        let mut checkpoint =
            |id: &str, place| Self::set_position(&positions_db, operation_id, id, place);
        let mut seq = 0;
        let mut event = |phase, completed| {
            progress(Progress {
                operation_id: operation_id.into(),
                seq,
                phase,
                completed,
                total,
            });
            seq += 1;
        };
        event(ProgressPhase::Recovering, 0);
        let restored = executor::restore(
            &intent.routes,
            &positions,
            !intent.logs_places,
            &mut checkpoint,
            &mut event,
        )?;
        let outcome = if restored.held.is_empty() {
            Outcome::RolledBack
        } else {
            Outcome::RecoveryRequired
        };
        let result = self.finish(&mut intent, outcome, &restored)?;
        event(ProgressPhase::Finished, result.applied);
        Ok(result)
    }
}
