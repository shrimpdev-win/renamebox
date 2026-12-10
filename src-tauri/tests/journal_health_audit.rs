use rename_box_lib::{
    journal::health::{CORRUPT_MARKER, ManagedJournal},
    model::{ErrorCode, SessionKind},
    state::AppState,
};
use rusqlite::{Connection, params};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tempfile::tempdir;

fn backups(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("journal.corrupt-")
                && p.extension().is_some_and(|e| e == "sqlite")
        })
        .collect()
}

#[test]
fn corrupt_files_allow_startup_and_are_preserved_on_explicit_reset() {
    let temp = tempdir().unwrap();
    let dir = temp.path();
    let damaged = [
        ("journal.sqlite", b"damaged main".as_slice()),
        ("journal.sqlite-wal", b"original WAL".as_slice()),
        ("journal.sqlite-shm", b"original SHM".as_slice()),
    ];
    for (name, bytes) in damaged {
        fs::write(dir.join(name), bytes).unwrap();
    }
    let app = AppState::new(dir.into()).unwrap();
    assert_eq!(app.journal.recovery_ids().unwrap(), [CORRUPT_MARKER]);
    assert_eq!(
        app.journal.get().err().unwrap().code,
        ErrorCode::JournalUnavailable
    );
    assert!(app.journal.list_history().unwrap().is_empty());
    assert_eq!(
        app.core
            .lock()
            .unwrap()
            .open(SessionKind::Sample)
            .unwrap()
            .catalog
            .files
            .len(),
        12
    );
    assert!(backups(dir).is_empty());
    app.journal.reset().unwrap();
    let archived = backups(dir);
    assert_eq!(archived.len(), 1);
    for (name, bytes) in damaged {
        let mut path = archived[0].as_os_str().to_owned();
        path.push(name.strip_prefix("journal.sqlite").unwrap());
        assert_eq!(fs::read(path).unwrap(), bytes);
    }
    assert!(app.journal.get().is_ok());
    assert!(app.journal.recovery_ids().unwrap().is_empty());
    let db = Connection::open(dir.join("journal.sqlite")).unwrap();
    assert_eq!(
        db.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "wal"
    );
    db.execute_batch(
        "CREATE TABLE preservation_test(value INTEGER); INSERT INTO preservation_test VALUES(42)",
    )
    .unwrap();
    drop(db);
    app.journal.reset().unwrap();
    let db = Connection::open(dir.join("journal.sqlite")).unwrap();
    assert_eq!(
        db.query_row("SELECT value FROM preservation_test", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        42
    );
    assert_eq!(backups(dir), archived);
}

#[test]
fn invalid_history_payload_is_detected_with_intact_sqlite_pages() {
    let temp = tempdir().unwrap();
    let path = temp.path().join("journal.sqlite");
    ManagedJournal::open(&path).get().unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute(
        "INSERT INTO batches(id,data) VALUES(?1,?2)",
        params!["broken", b"bad JSON"],
    )
    .unwrap();
    assert_eq!(
        db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    drop(db);
    let app = AppState::new(temp.path().into()).unwrap();
    assert_eq!(app.journal.recovery_ids().unwrap(), [CORRUPT_MARKER]);
    app.journal.reset().unwrap();
    assert!(app.journal.list_history().unwrap().is_empty());
    let archive = Connection::open(&backups(temp.path())[0]).unwrap();
    assert_eq!(
        archive
            .query_row("SELECT data FROM batches WHERE id='broken'", [], |r| r
                .get::<_, Vec<u8>>(0))
            .unwrap(),
        b"bad JSON"
    );
}

#[test]
fn damaged_recovery_positions_are_reported_on_startup() {
    let temp = tempdir().unwrap();
    let path = temp.path().join("journal.sqlite");
    ManagedJournal::open(&path).get().unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TABLE confirmed_places(operation TEXT,entry TEXT,place BLOB);
        INSERT INTO confirmed_places VALUES('op','entry',x'ff')",
    )
    .unwrap();
    drop(db);
    let journal = ManagedJournal::open(&path);
    assert_eq!(journal.recovery_ids().unwrap(), [CORRUPT_MARKER]);
    journal.reset().unwrap();
    assert!(journal.get().is_ok());
    assert_eq!(backups(temp.path()).len(), 1);
}

#[test]
fn interrupted_archive_resumes_before_opening_a_new_journal() {
    let temp = tempdir().unwrap();
    let dir = temp.path();
    fs::write(dir.join("journal.sqlite"), b"bad").unwrap();
    fs::write(
        dir.join("journal.corrupt-123.sqlite-wal"),
        b"already archived",
    )
    .unwrap();
    fs::write(dir.join("journal.reset-pending"), "123").unwrap();
    let journal = ManagedJournal::open(&dir.join("journal.sqlite"));
    assert_eq!(journal.recovery_ids().unwrap(), [CORRUPT_MARKER]);
    journal.reset().unwrap();
    assert_eq!(
        fs::read(dir.join("journal.corrupt-123.sqlite-wal")).unwrap(),
        b"already archived"
    );
    assert_eq!(
        fs::read(dir.join("journal.corrupt-123.sqlite")).unwrap(),
        b"bad"
    );
    assert!(!dir.join("journal.reset-pending").exists());
    assert!(journal.get().is_ok());
}

#[test]
fn new_schema_and_a_repaired_peer_are_preserved() {
    let temp = tempdir().unwrap();
    let path = temp.path().join("journal.sqlite");
    fs::write(&path, b"bad").unwrap();
    let first = ManagedJournal::open(&path);
    let second = ManagedJournal::open(&path);
    first.reset().unwrap();
    second.reset().unwrap();
    assert!(second.get().is_ok());
    assert_eq!(backups(temp.path()).len(), 1);
    let db = Connection::open(&path).unwrap();
    db.execute_batch("PRAGMA user_version=999;").unwrap();
    drop(db);
    let future = ManagedJournal::open(&path);
    assert_eq!(
        future.get().err().unwrap().code,
        ErrorCode::JournalUnavailable
    );
    assert!(future.reset().is_err());
    assert_eq!(backups(temp.path()).len(), 1);
    let db = Connection::open(&path).unwrap();
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        999
    );
}

#[test]
fn version_zero_does_not_adopt_existing_tables() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("journal.sqlite");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE foreign_data(id INTEGER)")
        .unwrap();
    drop(db);
    let unknown = ManagedJournal::open(&path);
    assert!(unknown.reset().is_err());
    assert!(backups(dir.path()).is_empty());
    let db = Connection::open(&path).unwrap();
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    db.execute_batch("DROP TABLE foreign_data; CREATE TABLE batches(id TEXT, data BLOB)")
        .unwrap();
    drop(db);
    let damaged = ManagedJournal::open(&path);
    assert_eq!(damaged.recovery_ids().unwrap(), [CORRUPT_MARKER]);
    assert!(backups(dir.path()).is_empty());
}
