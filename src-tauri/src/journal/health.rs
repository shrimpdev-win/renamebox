//! Keep previews and settings available while the persistent history is offline.
use super::{Journal, database};
use crate::model::{AppError, Id, UndoBatchRecord};
use rusqlite::{Connection, OpenFlags};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

pub const CORRUPT_MARKER: &str = "__journal_corrupt__";

enum Health {
    Ready(Journal),
    Corrupt(AppError),
    Unavailable(AppError),
}
pub struct ManagedJournal {
    path: PathBuf,
    health: Mutex<Health>,
}

enum ProbeError {
    Corrupt(String),
    Unavailable(String),
}
fn sql_error(error: rusqlite::Error) -> ProbeError {
    use rusqlite::ErrorCode::{DatabaseCorrupt, NotADatabase};
    match error.sqlite_error_code() {
        Some(DatabaseCorrupt | NotADatabase) => ProbeError::Corrupt(error.to_string()),
        _ => ProbeError::Unavailable(error.to_string()),
    }
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}
fn io_unavailable(e: io::Error) -> ProbeError {
    ProbeError::Unavailable(e.to_string())
}

// A SQLite page can be valid even when an application's stored JSON is damaged.
// Stream one batch/operation at a time so validation does not retain the history.
fn validate_records(db: &Connection) -> Result<(), ProbeError> {
    fn schema_error(e: rusqlite::Error) -> ProbeError {
        if e.sqlite_error_code() == Some(rusqlite::ErrorCode::Unknown) {
            ProbeError::Corrupt(e.to_string())
        } else {
            sql_error(e)
        }
    }
    fn decode<T: serde::de::DeserializeOwned>(
        row: &rusqlite::Row<'_>,
        col: usize,
    ) -> Result<Option<T>, ProbeError> {
        match row.get_ref(col).map_err(sql_error)? {
            rusqlite::types::ValueRef::Null => Ok(None),
            rusqlite::types::ValueRef::Blob(b) | rusqlite::types::ValueRef::Text(b) => {
                serde_json::from_slice(b)
                    .map(Some)
                    .map_err(|e| ProbeError::Corrupt(e.to_string()))
            }
            _ => Err(ProbeError::Corrupt("invalid history record type".into())),
        }
    }
    let mut batches = db
        .prepare("SELECT id,data FROM batches")
        .map_err(schema_error)?;
    let mut rows = batches.query([]).map_err(sql_error)?;
    while let Some(row) = rows.next().map_err(sql_error)? {
        let id: String = row.get(0).map_err(|e| ProbeError::Corrupt(e.to_string()))?;
        if !decode::<super::Batch>(row, 1)?.is_some_and(|b| b.header.batch_id == id) {
            return Err(ProbeError::Corrupt("invalid batch record".into()));
        }
    }
    let mut ops = db
        .prepare("SELECT id,batch,fingerprint,intent,result,rows FROM operations")
        .map_err(schema_error)?;
    let mut rows = ops.query([]).map_err(sql_error)?;
    while let Some(row) = rows.next().map_err(sql_error)? {
        let id: String = row.get(0).map_err(|e| ProbeError::Corrupt(e.to_string()))?;
        let intent = decode::<super::Intent>(row, 3)?;
        let result = decode::<crate::model::ExecutionResult>(row, 4)?;
        if (intent.is_none() && result.is_none())
            || intent.is_some_and(|i| i.operation != id)
            || result.is_some_and(|r| r.operation_id != id)
        {
            return Err(ProbeError::Corrupt("invalid operation record".into()));
        }
        decode::<Vec<crate::model::EntryResult>>(row, 5)?;
    }
    let has_positions: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='confirmed_places')",
            [],
            |r| r.get(0),
        )
        .map_err(sql_error)?;
    if has_positions {
        let mut positions = db
            .prepare("SELECT operation,entry,place FROM confirmed_places")
            .map_err(schema_error)?;
        let mut rows = positions.query([]).map_err(sql_error)?;
        while let Some(row) = rows.next().map_err(sql_error)? {
            if decode::<crate::storage::executor::Position>(row, 2)?.is_none() {
                return Err(ProbeError::Corrupt("missing recovery position".into()));
            }
        }
    }
    Ok(())
}

// Use a read-only connection before issuing any schema or journal_mode writes.
fn probe(path: &Path) -> Result<(), ProbeError> {
    let mut main = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            for suffix in ["-wal", "-shm", "-journal"] {
                if sidecar(path, suffix).try_exists().map_err(io_unavailable)? {
                    return Err(ProbeError::Corrupt(
                        "missing main database with sidecars".into(),
                    ));
                }
            }
            return Ok(());
        }
        Err(e) => return Err(io_unavailable(e)),
    };
    let len = main.metadata().map_err(io_unavailable)?.len();
    if len == 0 {
        return Err(ProbeError::Corrupt("empty journal file".into()));
    }
    let mut header = [0u8; 16];
    if len < 16 {
        return Err(ProbeError::Corrupt("truncated SQLite header".into()));
    }
    main.read_exact(&mut header).map_err(io_unavailable)?;
    if &header != b"SQLite format 3\0" {
        return Err(ProbeError::Corrupt("invalid SQLite header".into()));
    }
    drop(main);
    let db =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(sql_error)?;
    db.execute_batch("BEGIN DEFERRED").map_err(sql_error)?;
    let check: String = db
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(sql_error)?;
    if check != "ok" {
        return Err(ProbeError::Corrupt(check));
    }
    let version: i64 = db
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(sql_error)?;
    if version > 1 {
        return Err(ProbeError::Unavailable(format!(
            "unsupported history version {version}"
        )));
    }
    let schema: i64 = db.query_row(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN ('batches','operations')",
        [], |r| r.get(0)
    ).map_err(sql_error)?;
    if version == 0 {
        if schema != 0 {
            return Err(ProbeError::Corrupt("missing history schema version".into()));
        }
        let foreign_schema: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*')",
                [],
                |r| r.get(0),
            )
            .map_err(sql_error)?;
        if foreign_schema {
            return Err(ProbeError::Unavailable(
                "unrecognized SQLite database".into(),
            ));
        }
    }
    if version == 1 {
        if schema != 2 {
            return Err(ProbeError::Corrupt("history tables are missing".into()));
        }
        let foreign_key_error: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
                [],
                |r| r.get(0),
            )
            .map_err(sql_error)?;
        if foreign_key_error {
            return Err(ProbeError::Corrupt("orphaned history rows".into()));
        }
        validate_records(&db)?;
    }
    Ok(())
}

impl ManagedJournal {
    pub fn open(path: &Path) -> Self {
        let health = if path.with_extension("reset-pending").exists() {
            Health::Corrupt(database("interrupted history reset"))
        } else {
            Self::load(path)
        };
        Self {
            path: path.into(),
            health: Mutex::new(health),
        }
    }
    fn load(path: &Path) -> Health {
        match probe(path) {
            Ok(()) => match Journal::open(path) {
                Ok(journal) => Health::Ready(journal),
                Err(e) => Health::Unavailable(e),
            },
            Err(ProbeError::Corrupt(e)) => Health::Corrupt(database(e)),
            Err(ProbeError::Unavailable(e)) => Health::Unavailable(database(e)),
        }
    }
    fn state(&self) -> Result<MutexGuard<'_, Health>, AppError> {
        self.health
            .lock()
            .map_err(|_| database("journal state lock unavailable"))
    }
    pub fn get(&self) -> Result<Journal, AppError> {
        match &*self.state()? {
            Health::Ready(j) => Ok(j.clone()),
            Health::Corrupt(e) | Health::Unavailable(e) => Err(e.clone()),
        }
    }
    pub fn list_history(&self) -> Result<Vec<UndoBatchRecord>, AppError> {
        match &*self.state()? {
            Health::Ready(j) => j.list_history(),
            _ => Ok(Vec::new()),
        }
    }
    pub fn corrupt(&self) -> Result<bool, AppError> {
        Ok(matches!(*self.state()?, Health::Corrupt(_)))
    }
    pub fn recovery_ids(&self) -> Result<Vec<Id>, AppError> {
        match &*self.state()? {
            Health::Ready(j) => j.recovery_ids(),
            Health::Corrupt(_) => Ok(vec![CORRUPT_MARKER.into()]),
            Health::Unavailable(_) => Ok(Vec::new()),
        }
    }
    pub fn reset(&self) -> Result<(), AppError> {
        let mut health = self.state()?;
        if matches!(*health, Health::Ready(_)) {
            match probe(&self.path) {
                Ok(()) => return Ok(()),
                Err(ProbeError::Unavailable(e)) => return Err(database(e)),
                Err(ProbeError::Corrupt(e)) => *health = Health::Corrupt(database(e)),
            }
        }
        let shell = Journal {
            path: self.path.clone(),
            inspections: Default::default(),
        };
        let _writer = shell.writer()?;
        let marker = self.path.with_extension("reset-pending");
        let stamp = match fs::read_to_string(&marker) {
            Ok(s) => s.trim().parse::<u64>().map_err(database)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                // Another running instance may already have repaired the journal.
                match Self::load(&self.path) {
                    Health::Ready(j) => {
                        *health = Health::Ready(j);
                        return Ok(());
                    }
                    Health::Unavailable(e) => return Err(e),
                    Health::Corrupt(_) => {}
                }
                let mut stamp = chrono::Utc::now().timestamp_millis().unsigned_abs();
                loop {
                    let name = self
                        .path
                        .with_file_name(format!("journal.corrupt-{stamp}.sqlite"));
                    if !["", "-shm", "-wal", "-journal"]
                        .iter()
                        .any(|s| sidecar(&name, s).exists())
                    {
                        break;
                    }
                    stamp += 1;
                }
                // Publish only a complete, durable marker. A retry resumes this same backup set.
                let tmp = marker.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
                let mut f = File::create_new(&tmp).map_err(database)?;
                write!(f, "{stamp}").map_err(database)?;
                f.sync_all().map_err(database)?;
                drop(f);
                fs::rename(tmp, &marker).map_err(database)?;
                stamp
            }
            Err(e) => return Err(database(e)),
        };
        let backup = self
            .path
            .with_file_name(format!("journal.corrupt-{stamp}.sqlite"));
        // The main file moves last and is the commit point for the old set.
        if !backup.try_exists().map_err(database)? {
            for suffix in ["-shm", "-wal", "-journal", ""] {
                let from = sidecar(&self.path, suffix);
                if from.try_exists().map_err(database)? {
                    let to = sidecar(&backup, suffix);
                    if to.try_exists().map_err(database)? {
                        return Err(database("backup path is occupied"));
                    }
                    fs::rename(from, to).map_err(database)?;
                }
            }
        }
        fs::remove_file(&marker).map_err(database)?;
        // After this point a normal startup can initialize the fresh database.
        let ready = Journal::open(&self.path)?;
        *health = Health::Ready(ready);
        Ok(())
    }
}
