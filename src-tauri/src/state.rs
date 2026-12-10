use crate::{
    engine::{exif, preview},
    journal::health::ManagedJournal,
    model::*,
    sample::SampleHistory,
    storage::scanner::{self, Catalog},
};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

use uuid::Uuid;

pub type R<T> = Result<T, AppError>;
pub fn id() -> String {
    Uuid::new_v4().to_string()
}
pub fn error(code: ErrorCode) -> AppError {
    AppError::simple(code)
}
pub fn lock<T>(m: &Mutex<T>) -> R<MutexGuard<'_, T>> {
    m.lock().map_err(|_| error(ErrorCode::Busy))
}
pub fn page<T: Clone>(items: &[T], offset: u32, limit: u32) -> R<Vec<T>> {
    valid_limit(limit)?;
    Ok(items
        .iter()
        .skip(offset as usize)
        .take(limit as usize)
        .cloned()
        .collect())
}
pub fn valid_limit(limit: u32) -> R<()> {
    if (1..=256).contains(&limit) {
        Ok(())
    } else {
        Err(error(ErrorCode::InvalidInput))
    }
}
pub struct AppState {
    pub dir: PathBuf,
    pub journal: ManagedJournal,
    pub core: Mutex<Core>,
    pub active: Mutex<Option<Active>>,
    pub writer: Mutex<()>,
}
pub struct Active {
    pub progress: Progress,
    pub cancelled: bool,
    pub accepts_cancel: bool,
    pub last_event: Instant,
}
impl AppState {
    pub fn new(dir: PathBuf) -> R<Self> {
        std::fs::create_dir_all(&dir)
            .map_err(|e| error(ErrorCode::Io).with_os_code(e.raw_os_error()))?;
        let journal = ManagedJournal::open(&dir.join("journal.sqlite"));
        Ok(Self {
            dir,
            journal,
            core: Mutex::default(),
            active: Mutex::default(),
            writer: Mutex::new(()),
        })
    }
    pub fn drop_intake(&self, paths: Vec<PathBuf>) -> R<Id> {
        let mut core = lock(&self.core)?;
        let owner = core
            .sessions
            .iter()
            .find(|s| s.kind == SessionKind::Files)
            .map(|s| s.id.clone());
        core.intake(owner, paths, true)
    }
}
pub struct Session {
    pub id: Id,
    pub kind: SessionKind,
    pub catalog: Catalog,
    pub roots: Vec<PathBuf>,
    pub recursive: bool,
    snapshot: DiskSnapshot,
    pub selection_revision: u32,
    pub selection: Vec<Id>,
    pub plan: Option<Arc<Plan>>,
}
impl Session {
    pub fn new(kind: SessionKind) -> R<Self> {
        let catalog = match kind {
            SessionKind::Files => scanner::scan(&[], false, 1)?,
            SessionKind::Sample => scanner::sample(1),
        };
        let selection = catalog.files.iter().map(|f| f.id.clone()).collect();
        Ok(Self {
            id: id(),
            kind,
            catalog,
            roots: vec![],
            recursive: false,
            snapshot: DiskSnapshot::default(),
            selection_revision: 0,
            selection,
            plan: None,
        })
    }
    pub fn revision(&self, r: u32) -> R<()> {
        if self.catalog.result.revision == r {
            Ok(())
        } else {
            Err(error(ErrorCode::StalePlan))
        }
    }
    pub fn replace_roots(&mut self, roots: Vec<PathBuf>, recursive: bool) -> R<ScanResult> {
        if self.kind != SessionKind::Files {
            return Err(error(ErrorCode::Forbidden));
        }
        let catalog = scanner::scan(&roots, recursive, self.catalog.result.revision + 1)?;
        self.install_catalog(roots, recursive, catalog)
    }
    fn install_catalog(
        &mut self,
        roots: Vec<PathBuf>,
        recursive: bool,
        catalog: Catalog,
    ) -> R<ScanResult> {
        self.install_after_moves(roots, recursive, catalog, &HashMap::new())
    }
    fn install_after_moves(
        &mut self,
        roots: Vec<PathBuf>,
        recursive: bool,
        mut catalog: Catalog,
        moves: &HashMap<PathBuf, PathBuf>,
    ) -> R<ScanResult> {
        catalog.inherit_weak_ids(&self.catalog, moves);
        self.snapshot = DiskSnapshot::read(&catalog);
        self.roots = roots;
        self.recursive = recursive;
        self.plan = None;
        self.selection_revision += 1;
        let present: HashSet<_> = catalog.files.iter().map(|f| &f.id).collect();
        let previous: HashSet<_> = self.catalog.files.iter().map(|f| &f.id).collect();
        self.selection.retain(|id| present.contains(id));
        self.selection.extend(
            catalog
                .files
                .iter()
                .filter(|f| !previous.contains(&f.id))
                .map(|f| f.id.clone()),
        );
        self.catalog = catalog;
        Ok(self.catalog.result.clone())
    }
    pub fn move_roots(&mut self, changes: &HashMap<PathBuf, PathBuf>) -> R<()> {
        let roots: Vec<_> = self
            .roots
            .iter()
            .map(|p| changes.get(p).unwrap_or(p).clone())
            .collect();
        self.plan = None;
        let catalog = scanner::scan(&roots, self.recursive, self.catalog.result.revision + 1)?;
        self.install_after_moves(roots, self.recursive, catalog, changes)?;
        Ok(())
    }
    pub fn select(&mut self, revision: u32, ids: Vec<Id>) -> R<SelectionSyncResult> {
        self.revision(revision)?;
        let known: HashSet<&str> = self.catalog.files.iter().map(|f| f.id.as_str()).collect();
        let mut seen = HashSet::new();
        if ids
            .iter()
            .any(|s| !known.contains(s.as_str()) || !seen.insert(s))
        {
            return Err(error(ErrorCode::InvalidInput));
        }
        if self.selection != ids {
            self.plan = None;
            self.selection_revision += 1;
            self.selection = ids;
        }
        Ok(SelectionSyncResult {
            selection_revision: self.selection_revision,
        })
    }
    pub fn preview(
        &mut self,
        kind: SessionKind,
        rev: u32,
        sel: u32,
        request: Id,
        rules: Vec<RenameRule>,
        policy: ConflictPolicy,
    ) -> R<RenameBatchPlan> {
        self.revision(rev)?;
        if self.kind != kind || sel != self.selection_revision {
            return Err(error(ErrorCode::StalePlan));
        }
        self.plan = None;
        let exif_needed = rules.iter().any(|r| {
            matches!(
                r,
                RenameRule::Date {
                    enabled: true,
                    source: DateSource::Exif,
                    ..
                }
            )
        });
        let chosen: HashSet<&Id> = self.selection.iter().collect();
        if exif_needed && kind == SessionKind::Files {
            let chunk_size = self.catalog.files.len().div_ceil(4).max(1);
            std::thread::scope(|scope| {
                for chunk in self.catalog.files.chunks_mut(chunk_size) {
                    let chosen = &chosen;
                    scope.spawn(move || {
                        for f in chunk {
                            if chosen.contains(&f.id) && f.exif_state == ExifState::Pending {
                                exif::enrich(f);
                            }
                        }
                    });
                }
            });
        }
        let lookup: HashMap<&Id, &FileItem> =
            self.catalog.files.iter().map(|f| (&f.id, f)).collect();
        let files = self
            .selection
            .iter()
            .map(|s| {
                lookup
                    .get(s)
                    .map(|f| (**f).clone())
                    .ok_or_else(|| error(ErrorCode::StalePlan))
            })
            .collect::<R<Vec<_>>>()?;
        let occupied = if kind == SessionKind::Files {
            let chosen_names: HashSet<_> = files
                .iter()
                .map(|f| (f.display_parent.as_str(), f.name.as_str()))
                .collect();
            self.snapshot
                .occupants
                .iter()
                .filter(|(p, n)| !chosen_names.contains(&(p.as_str(), n.as_str())))
                .cloned()
                .collect()
        } else {
            self.catalog
                .files
                .iter()
                .filter(|f| !chosen.contains(&f.id))
                .map(|f| (f.display_parent.clone(), f.name.clone()))
                .collect::<Vec<_>>()
        };
        let today = if kind == SessionKind::Sample {
            chrono::NaiveDate::from_ymd_opt(2026, 12, 4).unwrap()
        } else {
            chrono::Local::now().date_naive()
        };
        let rows = preview::evaluate_compact_checked(
            &files,
            &rules,
            policy,
            &occupied,
            today,
            &self.snapshot.hard,
        )?;
        let (totals, warnings) = preview::compact_totals(&rows);
        let summary = RenameBatchPlan {
            plan_id: id(),
            session_id: self.id.clone(),
            revision: rev,
            request_id: request,
            conflict_policy: policy,
            selection_revision: sel,
            ready: totals.changed > 0
                && totals.pending == 0
                && (policy != ConflictPolicy::Block || totals.blocked == 0),
            totals,
            warnings,
        };
        self.plan = Some(Arc::new(Plan {
            header: summary.clone(),
            files,
            rows,
            rules,
            today,
            identities: self.snapshot.identities.clone(),
            truncated: self.catalog.result.truncated,
        }));
        Ok(summary)
    }
}
#[derive(Default)]
struct DiskSnapshot {
    hard: HashMap<Id, ConflictKind>,
    occupants: Vec<(String, String)>,
    identities: Arc<HashMap<Id, u64>>,
}
impl DiskSnapshot {
    fn read(catalog: &Catalog) -> Self {
        let files = &catalog.files;
        let parents: HashSet<_> = files.iter().map(|f| f.display_parent.as_str()).collect();
        let mut occupants = vec![];
        let mut unavailable = HashSet::new();
        let mut ambiguous = HashSet::new();
        for parent in parents {
            let Ok(entries) = std::fs::read_dir(parent) else {
                unavailable.insert(parent);
                continue;
            };
            let mut seen = HashSet::new();
            for entry in entries {
                match entry {
                    Ok(e) => {
                        if let Some(name) = e.file_name().to_str() {
                            let key = crate::engine::validator::name_key(name);
                            if !seen.insert(key.clone()) {
                                ambiguous.insert((parent, key));
                            }
                            occupants.push((parent.to_owned(), name.to_owned()));
                        }
                    }
                    Err(_) => {
                        unavailable.insert(parent);
                    }
                }
            }
        }
        let mut hard = HashMap::new();
        let mut identities = HashMap::new();
        for f in files {
            let path = Path::new(&f.display_parent).join(&f.name);
            if unavailable.contains(f.display_parent.as_str()) {
                hard.insert(f.id.clone(), ConflictKind::AccessDenied);
                continue;
            }
            let info = catalog.info.get(&path).copied().flatten();
            if info.is_some_and(|info| info.links > 1) {
                hard.insert(f.id.clone(), ConflictKind::UnsupportedEntry);
                continue;
            }
            if ambiguous.contains(&(
                f.display_parent.as_str(),
                crate::engine::validator::name_key(&f.name),
            )) {
                hard.insert(f.id.clone(), ConflictKind::DuplicateTarget);
                continue;
            }
            if let Err(reason) = crate::win32::rename_access(&path) {
                hard.insert(f.id.clone(), reason);
                continue;
            }
            if f.storage == Storage::Ntfs {
                if let Some(info) = info {
                    identities.insert(f.id.clone(), info.index);
                } else {
                    hard.insert(f.id.clone(), ConflictKind::UnavailableMetadata);
                }
            }
        }
        Self {
            occupants,
            identities: Arc::new(identities),
            hard,
        }
    }
}

pub struct Plan {
    pub header: RenameBatchPlan,
    pub files: Vec<FileItem>,
    pub rows: Vec<PreviewRow>,
    pub rules: Vec<RenameRule>,
    pub today: chrono::NaiveDate,
    pub identities: Arc<HashMap<Id, u64>>,
    pub truncated: bool,
}
impl Plan {
    pub fn entries(&self) -> impl Iterator<Item = (&FileItem, &PreviewRow)> {
        self.files.iter().zip(&self.rows)
    }
    pub fn page(
        &self,
        status: Option<PreviewStatus>,
        warning: Option<WarningKind>,
        query: Option<String>,
        only: bool,
        offset: u32,
        limit: u32,
    ) -> R<PreviewRowsPage> {
        valid_limit(limit)?;
        Ok(preview::compact_page(
            &self.rows,
            status,
            warning,
            query.as_deref(),
            only,
            offset,
            limit,
        ))
    }
    pub fn trace(&self, id: &str) -> R<Vec<TraceStep>> {
        let i = self
            .files
            .iter()
            .position(|f| f.id == id)
            .ok_or_else(|| error(ErrorCode::NotFound))?;
        preview::trace_for(
            &self.files[i],
            i as u32,
            &self.rows[i],
            &self.rules,
            self.today,
        )
    }
}

pub struct Intake {
    pub id: Id,
    pub owner: Option<Id>,
    pub paths: Vec<PathBuf>,
    created: Instant,
    pub dropped: bool,
    pub consumed: Option<ScanResult>,
}
impl Intake {
    pub fn pending(&self) -> bool {
        self.consumed.is_none() && self.created.elapsed() < Duration::from_secs(900)
    }
}
pub struct Inspection {
    pub batch: Id,
    pub summary: UndoInspection,
    pub rows: Vec<EntryResult>,
}
#[derive(Default)]
pub struct Core {
    pub active_kind: Option<SessionKind>,
    pub sessions: Vec<Session>,
    pub intakes: VecDeque<Intake>,
    pub inspections: VecDeque<Inspection>,
    pub sample: SampleHistory,
}
impl Core {
    pub fn open(&mut self, kind: SessionKind) -> R<&Session> {
        let pos = if let Some(i) = self.sessions.iter().position(|s| s.kind == kind) {
            i
        } else {
            self.sessions.push(Session::new(kind)?);
            self.sessions.len() - 1
        };
        let session = &self.sessions[pos];
        if kind == SessionKind::Files {
            for i in &mut self.intakes {
                if i.owner.is_none() {
                    i.owner = Some(session.id.clone());
                }
            }
        }
        Ok(session)
    }
    pub fn session(&mut self, id: &str) -> R<&mut Session> {
        self.sessions
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| error(ErrorCode::NotFound))
    }
    pub fn plan(&self, id: &str) -> R<Arc<Plan>> {
        self.sessions
            .iter()
            .filter_map(|s| s.plan.as_ref())
            .find(|p| p.header.plan_id == id)
            .cloned()
            .ok_or_else(|| error(ErrorCode::StalePlan))
    }
    pub fn intake(&mut self, owner: Option<Id>, paths: Vec<PathBuf>, dropped: bool) -> R<Id> {
        if paths.is_empty() || paths.iter().any(|p| !p.is_absolute()) {
            return Err(error(ErrorCode::InvalidInput));
        }
        self.intakes
            .retain(|i| i.created.elapsed() < Duration::from_secs(900));
        if self.intakes.len() >= 128 {
            self.intakes.pop_front();
        }
        let key = id();
        self.intakes.push_back(Intake {
            id: key.clone(),
            owner,
            paths,
            created: Instant::now(),
            dropped,
            consumed: None,
        });
        Ok(key)
    }
    pub fn scan_intake(
        &mut self,
        session: &str,
        key: &str,
        recursive: bool,
        folders: bool,
    ) -> R<ScanResult> {
        let grant = self
            .intakes
            .iter()
            .find(|i| {
                i.id == key
                    && i.owner.as_deref() == Some(session)
                    && i.created.elapsed() < Duration::from_secs(900)
            })
            .ok_or_else(|| error(ErrorCode::Forbidden))?;
        if let Some(result) = &grant.consumed {
            return Ok(result.clone());
        }
        if folders && grant.paths.iter().any(|p| !p.is_dir()) {
            return Err(error(ErrorCode::InvalidInput));
        }
        let paths = grant.paths.clone();
        let s = self.session(session)?;
        let mut roots = s.roots.clone();
        for p in paths {
            if !roots.contains(&p) {
                roots.push(p);
            }
        }
        if s.kind != SessionKind::Files {
            return Err(error(ErrorCode::Forbidden));
        }
        let result = if s.recursive == recursive {
            let catalog =
                scanner::scan_added(&roots, recursive, s.catalog.result.revision + 1, &s.catalog)?;
            s.install_catalog(roots, recursive, catalog)?
        } else {
            s.replace_roots(roots, recursive)?
        };
        self.intakes
            .iter_mut()
            .find(|g| g.id == key)
            .unwrap()
            .consumed = Some(result.clone());
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_intake_is_bound_to_files_and_consumed_once() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("data");
        let files = temp.path().join("files");
        std::fs::create_dir(&files).unwrap();
        let path = files.join("notes.txt");
        std::fs::write(&path, b"original").unwrap();
        let state = AppState::new(data).unwrap();
        let token = state.drop_intake(vec![path.clone()]).unwrap();
        let mut core = state.core.lock().unwrap();
        let sample = core.open(SessionKind::Sample).unwrap().id.clone();
        assert_eq!(
            core.scan_intake(&sample, &token, false, false)
                .unwrap_err()
                .code,
            ErrorCode::Forbidden
        );
        let real = core.open(SessionKind::Files).unwrap().id.clone();
        let scan = core.scan_intake(&real, &token, false, false).unwrap();
        assert_eq!(scan.count, 1);
        assert_eq!(
            core.scan_intake(&real, &token, false, false)
                .unwrap()
                .revision,
            scan.revision
        );
        let s = core.session(&real).unwrap();
        let old = s.selection_revision;
        let rules = vec![RenameRule::Insert {
            id: "insert".into(),
            enabled: true,
            position: InsertPosition::Front,
            index: 0,
            text: "x_".into(),
        }];
        let plan = s
            .preview(
                SessionKind::Files,
                scan.revision,
                old,
                "one".into(),
                rules,
                ConflictPolicy::AutoResolve,
            )
            .unwrap();
        assert!(plan.ready);
        assert_eq!(
            s.plan.as_ref().unwrap().rows[0].after.as_deref(),
            Some("x_notes.txt")
        );
        assert_eq!(
            s.select(scan.revision, vec!["unknown".into()])
                .unwrap_err()
                .code,
            ErrorCode::InvalidInput
        );
        s.select(scan.revision, vec![]).unwrap();
        assert!(core.plan(&plan.plan_id).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"original");
    }

    #[test]
    fn sample_execution_and_undo_never_enter_durable_history() {
        let temp = tempfile::tempdir().unwrap();
        let app = AppState::new(temp.path().join("data")).unwrap();
        let mut core = app.core.lock().unwrap();
        let s = core.open(SessionKind::Sample).unwrap().id.clone();
        let Core {
            sessions, sample, ..
        } = &mut *core;
        let s = sessions.iter_mut().find(|entry| entry.id == s).unwrap();
        let original: Vec<_> = s.catalog.files.iter().map(|f| f.name.clone()).collect();
        let rule = RenameRule::Insert {
            id: "insert".into(),
            enabled: true,
            position: InsertPosition::Front,
            index: 0,
            text: "demo_".into(),
        };
        let plan = s
            .preview(
                SessionKind::Sample,
                s.catalog.result.revision,
                s.selection_revision,
                "request".into(),
                vec![rule],
                ConflictPolicy::Block,
            )
            .unwrap();
        assert_eq!(plan.totals.changed, 12);
        let plan = s.plan.clone().unwrap();
        let run = sample.execute(s, &plan, "exec", "exec-key").unwrap();
        let (summary, rows) = sample.inspect(&run.batch_id, s).unwrap();
        assert_eq!(summary.eligible, 12);
        sample
            .undo(s, &run.batch_id, "undo", &rows, UndoScope::All, "undo-key")
            .unwrap();
        assert_eq!(
            s.catalog
                .files
                .iter()
                .map(|f| f.name.clone())
                .collect::<Vec<_>>(),
            original
        );
        assert!(app.journal.list_history().unwrap().is_empty());
    }
}
