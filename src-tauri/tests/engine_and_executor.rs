use rename_box_lib::{journal::Journal, model::*};
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::{TempDir, tempdir};

struct Fixture {
    _dir: TempDir,
    files: PathBuf,
    db: PathBuf,
    journal: Journal,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempdir().unwrap();
        let files = dir.path().join("files");
        fs::create_dir(&files).unwrap();
        let db = dir.path().join("data").join("journal.sqlite");
        let journal = Journal::open(&db).unwrap();
        Self {
            _dir: dir,
            files,
            db,
            journal,
        }
    }
    fn write(&self, name: &str, content: &str) {
        fs::write(self.files.join(name), content).unwrap();
    }
    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.files.join(name)).unwrap()
    }
    fn plan(&self, pairs: &[(&str, &str)]) -> Vec<(FileItem, PreviewRow)> {
        pairs
            .iter()
            .map(|&(from, to)| entry(&self.files, from, to))
            .collect()
    }
    fn execute(&self, op: &str, pairs: &[(&str, &str)]) -> ExecutionResult {
        self.journal
            .execute(op, op, &self.plan(pairs), &[], &|_| {}, &|| false)
            .unwrap()
    }
}
fn entry(dir: &Path, from: &str, to: &str) -> (FileItem, PreviewRow) {
    let item = FileItem {
        id: from.into(),
        name: from.into(),
        folder_ids: vec![],
        storage: Storage::Ntfs,
        display_parent: dir.to_str().unwrap().into(),
        size_bytes: fs::metadata(dir.join(from)).unwrap().len().to_string(),
        modified_at_ms: None,
        created_at_ms: None,
        exif_date: None,
        exif_state: ExifState::Missing,
    };
    let row = PreviewRow {
        file_id: from.into(),
        before: from.into(),
        after: Some(to.into()),
        status: PreviewStatus::Changed,
        auto_resolved: vec![],
        diff: vec![],
        conflicts: vec![],
        invalid_ranges: vec![],
        warnings: vec![],
    };
    (item, row)
}

#[test]
fn interleaved_swaps_publish_each_component_before_staging_the_next() {
    let f = Fixture::new();
    for name in ["a", "b", "x", "y"] {
        f.write(name, name);
    }
    let pairs = [("a", "b"), ("x", "y"), ("b", "a"), ("y", "x")];
    let phases = std::cell::RefCell::new(Vec::new());
    let observe = |p: Progress| {
        if matches!(p.phase, ProgressPhase::Staging | ProgressPhase::Publishing) {
            phases.borrow_mut().push(p.phase);
            if p.completed < 2 || (p.phase == ProgressPhase::Publishing && p.completed == 2) {
                assert_eq!(f.read("x"), "x");
                assert_eq!(f.read("y"), "y");
            }
            if p.completed >= 2 {
                assert_eq!(f.read("a"), "b");
                assert_eq!(f.read("b"), "a");
            }
        }
    };
    let result = f
        .journal
        .execute("p", "two-swaps", &f.plan(&pairs), &[], &observe, &|| false)
        .unwrap();
    assert_eq!(result.outcome, Outcome::Succeeded);
    use ProgressPhase::{Publishing, Staging};
    assert_eq!(
        &*phases.borrow(),
        &[
            Staging, Staging, Publishing, Publishing, Staging, Staging, Publishing, Publishing
        ]
    );
    for (from, to) in pairs {
        assert_eq!(f.read(to), from);
    }
}

#[test]
fn direct_and_coupled_moves_round_trip() {
    for pairs in [
        vec![("a", "b")],
        vec![("a", "b"), ("b", "a")],
        vec![("1", "2"), ("2", "3")],
        vec![("photo.JPG", "photo.jpg")],
    ] {
        let f = Fixture::new();
        for (name, _) in &pairs {
            f.write(name, name);
        }
        let result = f.execute("op", &pairs);
        assert_eq!(result.outcome, Outcome::Succeeded);
        for (before, after) in &pairs {
            assert_eq!(f.read(after), *before);
        }
        let reopened = Journal::open(&f.db).unwrap();
        let (inspection, approved) = reopened.inspect_undo(&result.batch_id).unwrap();
        assert_eq!(inspection.held, 0);
        let undone = reopened
            .undo(
                &result.batch_id,
                "undo",
                &approved,
                UndoScope::All,
                &|_| {},
                &|| false,
            )
            .unwrap();
        assert_eq!(undone.outcome, Outcome::Succeeded);
        for (name, _) in &pairs {
            assert_eq!(f.read(name), *name);
        }
        let names = fs::read_dir(&f.files)
            .unwrap()
            .map(|p| p.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(names.len(), pairs.len());
        assert!(
            pairs
                .iter()
                .all(|(name, _)| names.contains(&name.to_string()))
        );
        assert_eq!(
            reopened.list_history().unwrap()[0].state,
            BatchState::Undone
        );
    }
}

#[test]
fn edited_atomic_replacement_restores_only_name_and_partial_retry_skips_completed_rows() {
    let f = Fixture::new();
    f.write("old", "111");
    f.write("keep", "222");
    let batch = f
        .execute("rename", &[("old", "new"), ("keep", "other")])
        .batch_id;
    f.write("replacement", "333");
    fs::remove_file(f.files.join("new")).unwrap();
    fs::rename(f.files.join("replacement"), f.files.join("new")).unwrap();
    f.write("keep", "external");
    let (inspection, rows) = f.journal.inspect_undo(&batch).unwrap();
    assert_eq!((inspection.eligible, inspection.held), (1, 1));
    assert!(inspection.warnings.contains(&WarningKind::ModifiedContent));
    assert!(rows[0].warnings.contains(&WarningKind::ModifiedContent));
    assert_eq!(rows[1].reason, Some(EntryReason::TargetOccupied));
    assert_eq!(
        f.journal
            .undo(&batch, "all", &rows, UndoScope::All, &|_| {}, &|| false)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
    let result = f
        .journal
        .undo(
            &batch,
            "partial",
            &rows,
            UndoScope::Eligible,
            &|_| {},
            &|| false,
        )
        .unwrap();
    assert_eq!(result.applied, 1);
    assert_eq!(f.read("old"), "333");
    assert_eq!(f.read("keep"), "external");
    fs::remove_file(f.files.join("keep")).unwrap();
    let (_, rows) = f.journal.inspect_undo(&batch).unwrap();
    let result = f
        .journal
        .undo(&batch, "rest", &rows, UndoScope::Eligible, &|_| {}, &|| {
            false
        })
        .unwrap();
    assert_eq!(result.applied, 1);
    assert_eq!(f.read("keep"), "222");
}

#[test]
fn interrupted_wal_recovery_after_each_move_preserves_contents() {
    for pairs in [
        vec![("a", "b")],
        vec![("a", "b"), ("b", "a")],
        vec![("1", "2"), ("2", "3")],
        vec![("Case", "case")],
    ] {
        let steps = if pairs.len() == 1 && pairs[0].0 != "Case" {
            1
        } else {
            pairs.len() * 2
        };
        for after_moves in 1..=steps {
            let f = Fixture::new();
            for (name, _) in &pairs {
                f.write(name, name);
            }
            let count = std::cell::Cell::new(0);
            let crash = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                f.journal.execute(
                    "plan",
                    "dead",
                    &f.plan(&pairs),
                    &[],
                    &|p| {
                        if matches!(p.phase, ProgressPhase::Staging | ProgressPhase::Publishing) {
                            count.set(count.get() + 1);
                            assert_ne!(count.get(), after_moves, "simulated process interruption");
                        }
                    },
                    &|| false,
                )
            }));
            assert!(crash.is_err());
            let reopened = Journal::open(&f.db).unwrap();
            assert_eq!(reopened.recovery_ids().unwrap(), vec!["dead"]);
            assert_eq!(
                reopened.recover("dead", &|_| {}).unwrap().outcome,
                Outcome::RolledBack
            );
            assert!(reopened.recovery_ids().unwrap().is_empty());
            for (name, _) in &pairs {
                assert_eq!(f.read(name), *name);
            }
            assert_eq!(fs::read_dir(&f.files).unwrap().count(), pairs.len());
        }
    }
}

#[test]
fn late_occupant_is_preserved_and_prior_moves_rollback() {
    let f = Fixture::new();
    f.write("a", "first");
    f.write("c", "second");
    let result = f
        .journal
        .execute(
            "p",
            "o",
            &f.plan(&[("a", "b"), ("c", "d")]),
            &[],
            &|p| {
                if p.phase == ProgressPhase::Publishing && p.completed == 1 {
                    f.write("d", "external");
                }
            },
            &|| false,
        )
        .unwrap();
    assert_eq!(result.outcome, Outcome::RolledBack);
    assert_eq!(f.read("a"), "first");
    assert_eq!(f.read("c"), "second");
    assert_eq!(f.read("d"), "external");
    assert!(!f.files.join("b").exists());
}

#[test]
fn idempotency_later_batch_and_cross_instance_exclusion() {
    let f = Fixture::new();
    f.write("a", "hello");
    let plan = f.plan(&[("a", "b")]);
    let second = Journal::open(&f.db).unwrap();
    let result = f
        .journal
        .execute(
            "p",
            "o",
            &plan,
            &[],
            &|p| {
                if p.phase == ProgressPhase::Checking {
                    let err = second
                        .execute("other", "other", &plan, &[], &|_| {}, &|| false)
                        .unwrap_err();
                    assert_eq!(err.code, ErrorCode::Busy);
                }
            },
            &|| false,
        )
        .unwrap();
    assert_eq!(
        second
            .execute("p", "o", &plan, &[], &|_| {}, &|| false)
            .unwrap()
            .batch_id,
        result.batch_id
    );
    assert_eq!(
        second
            .execute("other", "o", &plan, &[], &|_| {}, &|| false)
            .unwrap_err()
            .code,
        ErrorCode::InvalidInput
    );
    let later = f.execute("next", &[("b", "c")]).batch_id;
    let (_, old_rows) = second.inspect_undo(&result.batch_id).unwrap();
    assert_eq!(old_rows[0].reason, Some(EntryReason::LaterBatch));
    let (_, rows) = second.inspect_undo(&later).unwrap();
    second
        .undo(&later, "undo-next", &rows, UndoScope::All, &|_| {}, &|| {
            false
        })
        .unwrap();
    assert_eq!(second.inspect_undo(&result.batch_id).unwrap().0.eligible, 1);
}

#[test]
fn cancellation_precedes_first_move_and_journal_retains_rules() {
    let f = Fixture::new();
    f.write("a", "original");
    let rules = [RenameRule::TrimEnd {
        id: "r".into(),
        enabled: false,
        count: 2,
    }];
    let result = f
        .journal
        .execute("p", "o", &f.plan(&[("a", "b")]), &rules, &|_| {}, &|| true)
        .unwrap();
    assert_eq!(result.outcome, Outcome::Cancelled);
    assert_eq!(f.read("a"), "original");
    let record = &f.journal.list_history().unwrap()[0];
    assert_eq!(record.rules_snapshot, rules);
    assert_eq!(record.remaining, 0);
    assert_eq!(
        f.journal
            .history_rows(&result.batch_id, 0, 10)
            .unwrap()
            .rows[0]
            .reason,
        Some(EntryReason::Cancelled)
    );
}

#[test]
fn keep_recent_fifty_and_preserve_wal_mode() {
    let f = Fixture::new();
    f.write("a", "hello");
    for i in 0..51 {
        let (a, b) = if i % 2 == 0 { ("a", "b") } else { ("b", "a") };
        f.execute(&format!("batch-{i}"), &[(a, b)]);
    }
    assert_eq!(
        Journal::open(&f.db).unwrap().list_history().unwrap().len(),
        50
    );
    let db = rusqlite::Connection::open(&f.db).unwrap();
    assert_eq!(
        db.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "wal"
    );
}

#[test]
fn process_exit_during_undo_recovers_prior_batch_after_restart() {
    const CHILD_PATH: &str = "RENAME_BOX_UNDO_CRASH_TEST_DIR";
    if let Some(dir) = std::env::var_os(CHILD_PATH) {
        let dir = PathBuf::from(dir);
        let journal = Journal::open(&dir.join("data/journal.sqlite")).unwrap();
        let batch = journal.list_history().unwrap()[0].batch_id.clone();
        let (_, rows) = journal.inspect_undo(&batch).unwrap();
        let _ = journal.undo(
            &batch,
            "interrupted-undo",
            &rows,
            UndoScope::All,
            &|p| {
                if p.phase == ProgressPhase::Staging {
                    std::process::exit(73);
                }
            },
            &|| false,
        );
        panic!("expected interruption between the first and second move");
    }
    let f = Fixture::new();
    f.write("a", "one");
    f.write("b", "two");
    let batch = f.execute("forward", &[("a", "b"), ("b", "a")]).batch_id;
    let code = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "process_exit_during_undo_recovers_prior_batch_after_restart",
        ])
        .env(CHILD_PATH, f._dir.path())
        .output()
        .unwrap()
        .status
        .code();
    assert_eq!(code, Some(73));
    let restarted = Journal::open(&f.db).unwrap();
    assert_eq!(restarted.recovery_ids().unwrap(), ["interrupted-undo"]);
    assert_eq!(
        restarted.inspect_undo(&batch).unwrap_err().code,
        ErrorCode::RecoveryRequired
    );
    assert_eq!(
        restarted
            .recover("interrupted-undo", &|_| {})
            .unwrap()
            .outcome,
        Outcome::RolledBack
    );
    assert_eq!(f.read("a"), "two");
    assert_eq!(f.read("b"), "one");
    let (_, rows) = restarted.inspect_undo(&batch).unwrap();
    assert_eq!(
        restarted
            .undo(&batch, "retry", &rows, UndoScope::All, &|_| {}, &|| false)
            .unwrap()
            .applied,
        2
    );
    assert_eq!(f.read("a"), "one");
    assert_eq!(f.read("b"), "two");
}

#[test]
fn unresolved_rollback_holds_writer_until_external_occupant_is_removed() {
    let f = Fixture::new();
    f.write("a", "first");
    f.write("c", "second");
    let r = f
        .journal
        .execute(
            "p",
            "blocked",
            &f.plan(&[("a", "b"), ("c", "d")]),
            &[],
            &|p| {
                if p.phase == ProgressPhase::Publishing && p.completed == 1 {
                    f.write("a", "outside original");
                    f.write("d", "outside destination");
                }
            },
            &|| false,
        )
        .unwrap();
    assert_eq!(r.outcome, Outcome::RecoveryRequired);
    assert_eq!(r.unresolved, 1);
    assert_eq!(f.read("a"), "outside original");
    assert_eq!(f.read("b"), "first");
    let reopened = Journal::open(&f.db).unwrap();
    let err = reopened
        .execute("new", "new", &f.plan(&[("c", "e")]), &[], &|_| {}, &|| {
            false
        })
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::RecoveryRequired);
    fs::remove_file(f.files.join("a")).unwrap();
    assert_eq!(
        reopened.recover("blocked", &|_| {}).unwrap().outcome,
        Outcome::RolledBack
    );
    assert_eq!(f.read("a"), "first");
    assert_eq!(f.read("d"), "outside destination");
}

#[test]
fn modified_warning_does_not_authorize_another_replacement_after_inspection() {
    let f = Fixture::new();
    f.write("original", "1");
    let batch = f.execute("rename", &[("original", "current")]).batch_id;
    f.write("current", "first edit");
    let (check, rows) = f.journal.inspect_undo(&batch).unwrap();
    assert!(check.warnings.contains(&WarningKind::ModifiedContent));
    f.write("new-version", "second edit");
    fs::remove_file(f.files.join("current")).unwrap();
    fs::rename(f.files.join("new-version"), f.files.join("current")).unwrap();
    let result = f.journal.undo_checked(
        "undo:check",
        &check.check_id,
        &batch,
        "undo",
        &rows,
        UndoScope::All,
        &|_| {},
        &|| false,
    );
    assert_eq!(result.unwrap_err().code, ErrorCode::StalePlan);
    assert_eq!(f.read("current"), "second edit");
    let (fresh, rows) = f.journal.inspect_undo(&batch).unwrap();
    f.journal
        .undo_checked(
            "undo:fresh",
            &fresh.check_id,
            &batch,
            "retry",
            &rows,
            UndoScope::All,
            &|_| {},
            &|| false,
        )
        .unwrap();
    assert_eq!(f.read("original"), "second edit");
}

#[test]
fn planned_ntfs_identity_is_required_and_survives_into_the_move() {
    let f = Fixture::new();
    f.write("a", "111");
    let plan = f.plan(&[("a", "b")]);
    let mut ids = std::collections::HashMap::new();
    assert_eq!(
        f.journal
            .execute_checked("p", "absent", &plan, &[], &ids, &|_| {}, &|| false)
            .unwrap_err()
            .code,
        ErrorCode::StalePlan
    );
    ids.insert(
        "a".to_owned(),
        rename_box_lib::win32::file_id(&f.files.join("a")).unwrap(),
    );
    f.write("next", "222");
    fs::remove_file(f.files.join("a")).unwrap();
    fs::rename(f.files.join("next"), f.files.join("a")).unwrap();
    assert_eq!(
        f.journal
            .execute_checked("p", "stale", &plan, &[], &ids, &|_| {}, &|| false)
            .unwrap_err()
            .code,
        ErrorCode::StalePlan
    );
    assert_eq!(f.read("a"), "222");
    assert!(f.journal.list_history().unwrap().is_empty());
}

#[test]
fn final_sigma_case_equivalence_uses_staging_and_can_be_undone() {
    let f = Fixture::new();
    f.write("ς.txt", "one");
    let staged = std::cell::Cell::new(false);
    let r = f
        .journal
        .execute(
            "p",
            "o",
            &f.plan(&[("ς.txt", "σ.txt")]),
            &[],
            &|p| {
                if p.phase == ProgressPhase::Staging {
                    staged.set(true);
                }
            },
            &|| false,
        )
        .unwrap();
    assert_eq!(r.outcome, Outcome::Succeeded);
    assert!(staged.get());
    let rows = f.journal.inspect_undo(&r.batch_id).unwrap().1;
    f.journal
        .undo(&r.batch_id, "back", &rows, UndoScope::All, &|_| {}, &|| {
            false
        })
        .unwrap();
    assert_eq!(
        fs::read_dir(&f.files)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .file_name(),
        "ς.txt"
    );
}

fn interrupt_after_publication(f: &Fixture, pairs: &[(&str, &str)], published: u32) {
    interrupt_after_moves(f, pairs, ProgressPhase::Publishing, published);
}

fn interrupt_after_moves(f: &Fixture, pairs: &[(&str, &str)], phase: ProgressPhase, moves: u32) {
    interrupt_plan_after_moves(f, &f.plan(pairs), phase, moves);
}

fn interrupt_plan_after_moves(
    f: &Fixture,
    plan: &[(FileItem, PreviewRow)],
    phase: ProgressPhase,
    moves: u32,
) {
    let completed = std::cell::Cell::new(0);
    let interrupted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = f.journal.execute(
            "interrupted",
            "interrupted",
            plan,
            &[],
            &|p| {
                if p.phase == phase {
                    completed.set(completed.get() + 1);
                    if completed.get() == moves {
                        panic!("simulated process termination");
                    }
                }
            },
            &|| false,
        );
    }));
    assert!(interrupted.is_err());
    assert_eq!(completed.get(), moves);
}

// Lose only the per-file position writes. The current-format intent remains durable.
fn restart_without_positions(f: &Fixture, expected_positions: usize) -> Journal {
    let db = rusqlite::Connection::open(&f.db).unwrap();
    assert_eq!(
        db.execute(
            "DELETE FROM confirmed_places WHERE operation=?1",
            ["interrupted"]
        )
        .unwrap(),
        expected_positions
    );
    drop(db);
    let reopened = Journal::open(&f.db).unwrap();
    assert_eq!(reopened.recovery_ids().unwrap(), ["interrupted"]);
    reopened
}

#[test]
fn power_loss_without_checkpoints_after_three_of_four_renames() {
    let f = Fixture::new();
    let pairs = [("a", "one"), ("b", "two"), ("c", "three"), ("d", "four")];
    for (source, _) in pairs {
        f.write(source, source);
    }
    interrupt_after_publication(&f, &pairs, 3);
    for (source, target) in &pairs[..3] {
        assert!(!f.files.join(source).exists());
        assert_eq!(f.read(target), *source);
    }
    assert_eq!(f.read("d"), "d");
    let reopened = restart_without_positions(&f, 3);
    let result = reopened.recover("interrupted", &|_| {}).unwrap();
    assert_eq!(result.outcome, Outcome::RolledBack);
    assert_eq!(result.unresolved, 0);
    assert!(reopened.recovery_ids().unwrap().is_empty());
    for (source, target) in pairs {
        assert_eq!(f.read(source), source);
        assert!(!f.files.join(target).exists());
    }
}

#[test]
fn power_loss_without_checkpoints_after_staging_both_swap_members() {
    let f = Fixture::new();
    f.write("left", "left contents");
    f.write("right", "right contents");
    let pairs = [("left", "right"), ("right", "left")];
    interrupt_after_moves(&f, &pairs, ProgressPhase::Staging, 2);
    let staged: Vec<_> = fs::read_dir(&f.files)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(staged.len(), 2);
    assert!(
        staged
            .iter()
            .all(|name| name.to_string_lossy().starts_with(".__br_tmp_"))
    );
    let reopened = restart_without_positions(&f, 2);
    let result = reopened.recover("interrupted", &|_| {}).unwrap();
    assert_eq!(result.outcome, Outcome::RolledBack);
    assert_eq!(result.unresolved, 0);
    assert!(reopened.recovery_ids().unwrap().is_empty());
    assert_eq!(f.read("left"), "left contents");
    assert_eq!(f.read("right"), "right contents");
    for name in staged {
        assert!(!f.files.join(name).exists());
    }
}

fn recovery_routes(f: &Fixture) -> Vec<serde_json::Value> {
    let db = rusqlite::Connection::open(&f.db).unwrap();
    let bytes: Vec<u8> = db
        .query_row(
            "SELECT intent FROM operations WHERE id='interrupted'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let intent: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(intent["logs_places"], true);
    intent["routes"].as_array().unwrap().clone()
}

fn rewind_checkpoint(f: &Fixture, source: &str, position: Option<serde_json::Value>) {
    let routes = recovery_routes(f);
    let route = routes
        .iter()
        .find(|r| Path::new(r["source"].as_str().unwrap()) == f.files.join(source))
        .unwrap();
    let entry = route["id"].as_str().unwrap();
    let db = rusqlite::Connection::open(&f.db).unwrap();
    let changed = match position {
        Some(value) => db.execute(
            "UPDATE confirmed_places SET place=?1 WHERE operation='interrupted' AND entry=?2",
            rusqlite::params![serde_json::to_vec(&value).unwrap(), entry],
        ),
        None => db.execute(
            "DELETE FROM confirmed_places WHERE operation='interrupted' AND entry=?1",
            [entry],
        ),
    }
    .unwrap();
    assert_eq!(changed, 1);
}

fn files_with_content(f: &Fixture) -> std::collections::BTreeMap<String, String> {
    fs::read_dir(&f.files)
        .unwrap()
        .map(|item| {
            let item = item.unwrap();
            (
                item.file_name().into_string().unwrap(),
                fs::read_to_string(item.path()).unwrap(),
            )
        })
        .collect()
}

fn assert_restart_restores(f: &Fixture, expected: &std::collections::BTreeMap<String, String>) {
    let journal = Journal::open(&f.db).unwrap();
    assert_eq!(journal.recovery_ids().unwrap(), ["interrupted"]);
    let result = journal.recover("interrupted", &|_| {}).unwrap();
    assert_eq!(result.outcome, Outcome::RolledBack);
    assert_eq!(result.unresolved, 0);
    assert_eq!(&files_with_content(f), expected);
    assert!(journal.recovery_ids().unwrap().is_empty());
}

fn swap_after_lost_final_checkpoint(hint: serde_json::Value) {
    let f = Fixture::new();
    f.write("left", "original left");
    f.write("right", "original right");
    let before = files_with_content(&f);
    interrupt_after_publication(&f, &[("left", "right"), ("right", "left")], 2);
    assert_eq!(f.read("left"), "original right");
    assert_eq!(f.read("right"), "original left");
    // The other member still has its current checkpoint.
    rewind_checkpoint(&f, "left", Some(hint));
    assert_restart_restores(&f, &before);
}

#[test]
fn r1_v2_a_completed_swap_with_stale_settled_temp() {
    swap_after_lost_final_checkpoint(serde_json::json!("Temp"));
}

#[test]
fn r1_v2_a_completed_swap_with_stale_source_to_temp_attempt() {
    swap_after_lost_final_checkpoint(serde_json::json!({"from":"Source","to":"Temp"}));
}

#[test]
fn r1_v2_b_partly_published_swap_with_only_its_first_staging_checkpoint() {
    let f = Fixture::new();
    f.write("a", "alpha");
    f.write("b", "beta");
    let before = files_with_content(&f);
    interrupt_after_publication(&f, &[("a", "b"), ("b", "a")], 1);
    let during = files_with_content(&f);
    assert_eq!(during["b"], "alpha");
    assert!(
        during
            .iter()
            .any(|(k, v)| k.starts_with(".__br_tmp_") && v == "beta")
    );
    rewind_checkpoint(&f, "a", Some(serde_json::json!("Temp")));
    rewind_checkpoint(&f, "b", None);
    assert_restart_restores(&f, &before);
}

#[test]
fn r1_v2_c_loss_of_last_restore_checkpoint_after_process_exit_during_rollback() {
    const CHILD_DB: &str = "RENAME_BOX_R1_V2_ROLLBACK_DB";
    if let Some(db) = std::env::var_os(CHILD_DB) {
        let journal = Journal::open(Path::new(&db)).unwrap();
        let _ = journal.recover("interrupted", &|p| {
            if p.phase == ProgressPhase::RollingBack && p.completed == 2 {
                std::process::exit(73);
            }
        });
        panic!("rollback failed to reach the last filesystem move");
    }
    let f = Fixture::new();
    f.write("a", "alpha");
    f.write("b", "beta");
    let before = files_with_content(&f);
    interrupt_after_publication(&f, &[("a", "one"), ("b", "two")], 2);
    assert_eq!(f.read("one"), "alpha");
    assert_eq!(f.read("two"), "beta");
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "r1_v2_c_loss_of_last_restore_checkpoint_after_process_exit_during_rollback",
        ])
        .env(CHILD_DB, &f.db)
        .output()
        .unwrap();
    assert_eq!(child.status.code(), Some(73), "{child:?}");
    assert_eq!(files_with_content(&f), before);
    // One persisted Target hints at a pre-rollback state, the other Source survives.
    rewind_checkpoint(&f, "a", Some(serde_json::json!("Target")));
    assert_restart_restores(&f, &before);
}

fn interrupt_on_weak_storage(
    f: &Fixture,
    pairs: &[(&str, &str)],
    storage: Storage,
    phase: ProgressPhase,
    moves: u32,
) {
    let mut plan = f.plan(pairs);
    for (file, _) in &mut plan {
        file.storage = storage;
    }
    interrupt_plan_after_moves(f, &plan, phase, moves);
    let routes = recovery_routes(f);
    assert_eq!(routes.len(), pairs.len());
    for route in routes {
        assert_eq!(
            route["stamp"]["storage"],
            serde_json::to_value(storage).unwrap()
        );
        assert!(route["stamp"]["file_id"].is_null());
    }
}

#[test]
fn r1_v2_d_three_network_or_exfat_renames_lose_all_position_records() {
    for storage in [Storage::Smb, Storage::Exfat] {
        let f = Fixture::new();
        let pairs = [("a", "one"), ("b", "two"), ("c", "three"), ("d", "four")];
        for (i, (source, _)) in pairs.iter().enumerate() {
            f.write(source, &source.repeat(i + 1));
        }
        let before = files_with_content(&f);
        interrupt_on_weak_storage(&f, &pairs, storage, ProgressPhase::Publishing, 3);
        for (source, target) in &pairs[..3] {
            assert_eq!(f.read(target), before[*source]);
            assert!(!f.files.join(source).exists());
        }
        assert_eq!(f.read("d"), before["d"]);
        restart_without_positions(&f, 3);
        assert_restart_restores(&f, &before);
    }
}

#[test]
fn r1_v2_e_both_network_or_exfat_swap_members_staged_without_position_records() {
    for storage in [Storage::Smb, Storage::Exfat] {
        let f = Fixture::new();
        f.write("left", "x");
        f.write("right", "xx");
        let before = files_with_content(&f);
        interrupt_on_weak_storage(
            &f,
            &[("left", "right"), ("right", "left")],
            storage,
            ProgressPhase::Staging,
            2,
        );
        let staged = files_with_content(&f);
        assert_eq!(staged.len(), 2);
        assert!(staged.keys().all(|k| k.starts_with(".__br_tmp_")));
        restart_without_positions(&f, 2);
        assert_restart_restores(&f, &before);
    }
}

fn assert_ambiguous_recovery_preserves_all_files(f: &Fixture) {
    let expected = files_with_content(f);
    let journal = Journal::open(&f.db).unwrap();
    for _ in 0..2 {
        let result = journal.recover("interrupted", &|_| {}).unwrap();
        assert_eq!(result.outcome, Outcome::RecoveryRequired);
        assert!(result.unresolved > 0);
        assert_eq!(files_with_content(f), expected);
        assert_eq!(journal.recovery_ids().unwrap(), ["interrupted"]);
    }
}

fn set_fixture_mtime(f: &Fixture, name: &str, seconds: u64) {
    fs::File::options()
        .write(true)
        .open(f.files.join(name))
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(seconds))
        .unwrap();
}

#[test]
fn r1_v2_weak_ambiguous_size_and_mtime_cannot_select_a_file() {
    let f = Fixture::new();
    f.write("a", "aaa");
    set_fixture_mtime(&f, "a", 1_700_000_000);
    interrupt_on_weak_storage(
        &f,
        &[("a", "b")],
        Storage::Smb,
        ProgressPhase::Publishing,
        1,
    );
    f.write("a", "ext");
    set_fixture_mtime(&f, "a", 1_700_000_000);
    assert_eq!(
        fs::metadata(f.files.join("a")).unwrap().modified().unwrap(),
        fs::metadata(f.files.join("b")).unwrap().modified().unwrap()
    );
    restart_without_positions(&f, 1);
    assert_ambiguous_recovery_preserves_all_files(&f);
}

#[test]
fn r1_v2_weak_unrelated_occupant_with_different_signature_is_preserved() {
    // Isolate each half of the signature, including at the original path.
    for (occupant, content, seconds) in [
        ("a", "ext", 1_700_000_002),
        ("b", "ext", 1_700_000_002),
        ("a", "external", 1_700_000_000),
        ("b", "external", 1_700_000_000),
    ] {
        let f = Fixture::new();
        f.write("a", "abc");
        set_fixture_mtime(&f, "a", 1_700_000_000);
        interrupt_on_weak_storage(
            &f,
            &[("a", "b")],
            Storage::Exfat,
            ProgressPhase::Publishing,
            1,
        );
        fs::remove_file(f.files.join("b")).unwrap();
        f.write(occupant, content);
        set_fixture_mtime(&f, occupant, seconds);
        restart_without_positions(&f, 1);
        assert_ambiguous_recovery_preserves_all_files(&f);
    }
}

#[test]
fn r1_v2_stale_source_checkpoint_cannot_claim_external_file_after_atomically_replaced_target() {
    let f = Fixture::new();
    f.write("a", "original");
    interrupt_after_publication(&f, &[("a", "b")], 1);
    replace_document(&f, "b", "edited");
    f.write("a", "external");
    rewind_checkpoint(&f, "a", Some(serde_json::json!("Source")));
    assert_ambiguous_recovery_preserves_all_files(&f);
}

#[test]
fn r1_v2_stale_temp_checkpoint_cannot_move_external_file_after_atomically_replaced_swap_member() {
    let f = Fixture::new();
    f.write("a", "first");
    f.write("b", "second");
    interrupt_after_publication(&f, &[("a", "b"), ("b", "a")], 2);
    let temp = ntfs_temp_for_source(&f, "a");
    replace_document(&f, "b", "edited first");
    fs::write(temp, "external").unwrap();
    rewind_checkpoint(&f, "a", Some(serde_json::json!("Temp")));
    assert_ambiguous_recovery_preserves_all_files(&f);
}

fn ntfs_temp_for_source(f: &Fixture, source: &str) -> PathBuf {
    let routes = recovery_routes(f);
    let route = routes
        .iter()
        .find(|r| Path::new(r["source"].as_str().unwrap()) == f.files.join(source))
        .unwrap();
    assert!(route["stamp"]["file_id"].is_number());
    PathBuf::from(route["temp"].as_str().unwrap())
}

#[cfg(windows)]
#[test]
fn r1_v2_case_changed_chain_target_prevents_claiming_external_temp() {
    let f = Fixture::new();
    f.write("a", "first original");
    f.write("b", "second original");
    interrupt_after_publication(&f, &[("a", "b"), ("b", "c")], 2);
    assert_eq!(f.read("b"), "first original");
    assert_eq!(f.read("c"), "second original");

    fs::rename(f.files.join("c"), f.files.join("C")).unwrap();
    let temp = ntfs_temp_for_source(&f, "b");
    fs::write(&temp, "external file").unwrap();
    rewind_checkpoint(&f, "a", None);
    rewind_checkpoint(&f, "b", Some(serde_json::json!("Temp")));

    // Enumeration checks the retained spelling even on case-insensitive NTFS.
    let before = files_with_content(&f);
    assert_eq!(before.len(), 3);
    assert_eq!(before["C"], "second original");
    assert_eq!(before["b"], "first original");
    assert_eq!(
        before[temp.file_name().unwrap().to_str().unwrap()],
        "external file"
    );
    assert_ambiguous_recovery_preserves_all_files(&f);
    assert!(!f.files.join("a").exists());
}

#[test]
fn r1_v2_directory_at_chain_target_prevents_claiming_external_temp() {
    let f = Fixture::new();
    f.write("1", "first original");
    f.write("2", "second original");
    interrupt_after_publication(&f, &[("1", "2"), ("2", "3")], 2);
    assert_eq!(f.read("2"), "first original");
    assert_eq!(f.read("3"), "second original");

    let temp = ntfs_temp_for_source(&f, "2");
    fs::rename(f.files.join("3"), f.files.join("saved original")).unwrap();
    fs::create_dir(f.files.join("3")).unwrap();
    f.write("3/sentinel", "directory contents");
    fs::write(&temp, "external file").unwrap();
    rewind_checkpoint(&f, "2", Some(serde_json::json!("Temp")));

    let journal = Journal::open(&f.db).unwrap();
    let result = journal.recover("interrupted", &|_| {}).unwrap();
    assert_eq!(result.outcome, Outcome::RecoveryRequired);
    assert_eq!(result.unresolved, 2);
    let rows = journal.operation_rows("interrupted", 0, 2).unwrap();
    assert_eq!(
        rows.iter().find(|row| row.before == "2").unwrap().reason,
        Some(EntryReason::UnsupportedEntry)
    );
    assert!(!f.files.join("1").exists());
    assert_eq!(f.read("2"), "first original");
    assert_eq!(f.read("saved original"), "second original");
    assert_eq!(f.read("3/sentinel"), "directory contents");
    assert_eq!(fs::read_to_string(temp).unwrap(), "external file");
}

fn replace_document(f: &Fixture, target: &str, data: &str) {
    f.write("editor-temp", data);
    fs::remove_file(f.files.join(target)).unwrap();
    fs::rename(f.files.join("editor-temp"), f.files.join(target)).unwrap();
}

fn simulate_legacy_wal(f: &Fixture) {
    rusqlite::Connection::open(&f.db).unwrap().execute_batch("
      ALTER TABLE confirmed_places RENAME TO audit_hidden_new_table;
      UPDATE operations SET intent=CAST(json_remove(CAST(intent AS TEXT),'$.logs_places','$.failure') AS BLOB)
      WHERE intent IS NOT NULL;").unwrap();
}

#[test]
fn restart_recovers_edited_or_atomically_replaced_document_at_confirmed_or_inflight_location() {
    for scenario in ["edit", "replace", "inflight", "legacy"] {
        let f = Fixture::new();
        f.write("source", "111");
        interrupt_after_publication(&f, &[("source", "target")], 1);
        let pending = f.journal.operation_rows("interrupted", 0, 10).unwrap();
        assert_eq!(pending[0].status, EntryStatus::Unresolved);
        assert_eq!(pending[0].undo_state, UndoState::Held);
        match scenario {
            "edit" => f.write("target", "updated bytes"),
            _ => replace_document(&f, "target", "333"),
        }
        if scenario == "inflight" {
            // Recreate the WAL image immediately after the OS rename and before
            // the completion checkpoint. The previously committed attempt survives.
            rusqlite::Connection::open(&f.db)
                .unwrap()
                .execute(
                    "UPDATE confirmed_places SET place=?1",
                    [
                        serde_json::to_vec(&serde_json::json!({"from":"Source","to":"Target"}))
                            .unwrap(),
                    ],
                )
                .unwrap();
        } else if scenario == "legacy" {
            simulate_legacy_wal(&f);
        }
        let before = fs::read(f.files.join("target")).unwrap();
        let reopened = Journal::open(&f.db).unwrap();
        let result = reopened.recover("interrupted", &|_| {}).unwrap();
        assert_eq!(result.outcome, Outcome::RolledBack, "{scenario}");
        assert_eq!(fs::read(f.files.join("source")).unwrap(), before);
        assert!(!f.files.join("target").exists());
        assert!(reopened.recovery_ids().unwrap().is_empty());
        let row = reopened
            .operation_rows("interrupted", 0, 1)
            .unwrap()
            .pop()
            .unwrap();
        assert!(
            row.warnings.contains(&WarningKind::ModifiedContent),
            "{scenario}"
        );
        assert_eq!(row.reason, Some(EntryReason::Rollback));
        assert!(
            reopened.history_rows(&result.batch_id, 0, 1).unwrap().rows[0]
                .warnings
                .contains(&WarningKind::ModifiedContent)
        );
    }
}

#[test]
fn dismissed_legacy_or_current_recovery_keeps_named_reasons_and_preserves_external_files() {
    for legacy in [true, false] {
        let f = Fixture::new();
        for name in ["a", "c", "e"] {
            f.write(name, name);
        }
        interrupt_after_publication(&f, &[("a", "b"), ("c", "d"), ("e", "f")], 3);
        fs::remove_file(f.files.join("d")).unwrap();
        f.write("a", "outside");
        let reopened = Journal::open(&f.db).unwrap();
        let unresolved = reopened.recover("interrupted", &|_| {}).unwrap();
        assert_eq!(unresolved.outcome, Outcome::RecoveryRequired);
        assert_eq!(unresolved.unresolved, 2);
        let rows = reopened.operation_rows("interrupted", 0, 10).unwrap();
        let actual = rows
            .iter()
            .map(|r| (r.before.as_str(), r.after.as_deref(), r.reason))
            .collect::<Vec<_>>();
        assert_eq!(
            actual,
            [
                ("a", Some("b"), Some(EntryReason::TargetOccupied)),
                ("c", Some("d"), Some(EntryReason::SourceMissing)),
                ("e", Some("f"), Some(EntryReason::Rollback))
            ]
        );
        assert!(
            rows.iter()
                .all(|r| r.display_parent == f.files.to_str().unwrap())
        );
        if legacy {
            simulate_legacy_wal(&f);
        }
        let reopened = Journal::open(&f.db).unwrap();
        reopened.dismiss_recovery("interrupted").unwrap();
        reopened.dismiss_recovery("interrupted").unwrap();
        let reopened = Journal::open(&f.db).unwrap();
        assert!(reopened.recovery_ids().unwrap().is_empty());
        let last = reopened
            .operation_status("interrupted")
            .unwrap()
            .result
            .unwrap();
        assert_eq!(last.outcome, Outcome::Partial);
        assert_eq!(last.unresolved, 2);
        assert_eq!(
            reopened.list_history().unwrap()[0].state,
            BatchState::Partial
        );
        assert_eq!(
            reopened
                .history_rows(&unresolved.batch_id, 0, 1)
                .unwrap()
                .rows[0]
                .reason,
            Some(EntryReason::TargetOccupied)
        );
        assert_eq!(f.read("a"), "outside");
        assert_eq!(f.read("b"), "a");
        assert_eq!(f.read("e"), "e");
        assert_eq!(f.execute("next", &[("e", "new")]).applied, 1);
    }
}

#[test]
fn recovery_does_not_claim_unattempted_targets_or_ambiguous_inflight_replacements() {
    let f = Fixture::new();
    f.write("a", "first");
    f.write("c", "second");
    interrupt_after_publication(&f, &[("a", "b"), ("c", "d")], 1);
    fs::remove_file(f.files.join("c")).unwrap();
    f.write("d", "unrelated");
    f.write("a", "outside");
    replace_document(&f, "b", "edited");
    rusqlite::Connection::open(&f.db)
        .unwrap()
        .execute(
            "UPDATE confirmed_places SET place=?1",
            [serde_json::to_vec(&serde_json::json!({"from":"Source","to":"Target"})).unwrap()],
        )
        .unwrap();
    let reopened = Journal::open(&f.db).unwrap();
    let result = reopened.recover("interrupted", &|_| {}).unwrap();
    assert_eq!(result.unresolved, 2);
    assert_eq!(f.read("a"), "outside");
    assert_eq!(f.read("b"), "edited");
    assert!(!f.files.join("c").exists());
    assert_eq!(f.read("d"), "unrelated");

    // Losing the attempt record does not prove the external source is the original.
    let reopened = restart_without_positions(&f, 1);
    let result = reopened.recover("interrupted", &|_| {}).unwrap();
    assert_eq!(result.outcome, Outcome::RecoveryRequired);
    assert_eq!(result.unresolved, 2);
    let rows = reopened.operation_rows("interrupted", 0, 2).unwrap();
    assert_eq!(rows[0].reason, Some(EntryReason::SourceChanged));
    assert_eq!(f.read("a"), "outside");
    assert_eq!(f.read("b"), "edited");
    assert!(!f.files.join("c").exists());
    assert_eq!(f.read("d"), "unrelated");
}

#[test]
fn corrected_swap_member_is_recovered_only_after_verifying_both_return_addresses() {
    let f = Fixture::new();
    f.write("a", "first");
    f.write("b", "second");
    interrupt_after_publication(&f, &[("a", "b"), ("b", "a")], 2);
    replace_document(&f, "b", "edited first");
    let result = f.journal.recover("interrupted", &|_| {}).unwrap();
    assert_eq!(result.outcome, Outcome::RolledBack);
    assert_eq!(f.read("a"), "edited first");
    assert_eq!(f.read("b"), "second");
}

#[test]
fn rollback_distinguishes_the_offending_row_from_reverted_and_unattempted_rows() {
    let f = Fixture::new();
    for name in ["a", "b", "c"] {
        f.write(name, name);
    }
    let rows = f.plan(&[("a", "one"), ("b", "two"), ("c", "three")]);
    let result = f
        .journal
        .execute(
            "p",
            "o",
            &rows,
            &[],
            &|p| {
                if p.phase == ProgressPhase::Publishing && p.completed == 1 {
                    f.write("two", "other program");
                }
            },
            &|| false,
        )
        .unwrap();
    assert_eq!(result.outcome, Outcome::RolledBack);
    let report = f.journal.operation_rows("o", 0, 3).unwrap();
    assert_eq!(report[0].reason, Some(EntryReason::Rollback));
    assert_eq!(report[1].reason, Some(EntryReason::TargetOccupied));
    assert_eq!(report[2].reason, Some(EntryReason::Dependency));
    assert_eq!(report[1].before, "b");
    assert_eq!(report[1].after.as_deref(), Some("two"));
    assert_eq!(report[1].display_parent, f.files.to_str().unwrap());
    assert_eq!(f.read("two"), "other program");
}

#[cfg(windows)]
#[test]
fn lock_and_hardlink_created_after_approval_have_specific_row_reasons() {
    use std::os::windows::fs::OpenOptionsExt;
    for expected in [EntryReason::Locked, EntryReason::UnsupportedEntry] {
        let f = Fixture::new();
        f.write("a", "first");
        f.write("b", "second");
        let rows = f.plan(&[("a", "one"), ("b", "two")]);
        let lock = std::cell::RefCell::new(None::<fs::File>);
        let result = f
            .journal
            .execute(
                "p",
                "o",
                &rows,
                &[],
                &|p| {
                    if p.phase == ProgressPhase::Publishing && p.completed == 1 {
                        if expected == EntryReason::Locked {
                            *lock.borrow_mut() = Some(
                                fs::OpenOptions::new()
                                    .read(true)
                                    .share_mode(0)
                                    .open(f.files.join("b"))
                                    .unwrap(),
                            );
                        } else {
                            fs::hard_link(f.files.join("b"), f.files.join("link")).unwrap();
                        }
                    }
                },
                &|| false,
            )
            .unwrap();
        assert_eq!(result.outcome, Outcome::RolledBack);
        let report = f.journal.operation_rows("o", 0, 2).unwrap();
        assert_eq!(report[1].reason, Some(expected));
        assert_eq!(report[0].reason, Some(EntryReason::Rollback));
    }
}

#[test]
fn zero_applied_operations_do_not_evict_successful_undo_slots() {
    let f = Fixture::new();
    f.write("name-0", "content");
    let mut oldest = String::new();
    for i in 0..50 {
        let result = f.execute(
            &format!("success-{i}"),
            &[(&format!("name-{i}"), &format!("name-{}", i + 1))],
        );
        if i == 0 {
            oldest = result.batch_id;
        }
    }
    for i in 0..51 {
        let result = f
            .journal
            .execute(
                "cancelled",
                &format!("cancel-{i}"),
                &f.plan(&[("name-50", "unused")]),
                &[],
                &|_| {},
                &|| true,
            )
            .unwrap();
        assert_eq!(result.applied, 0);
    }
    let history = f.journal.list_history().unwrap();
    assert_eq!(history.iter().filter(|r| r.applied > 0).count(), 50);
    assert!(history.iter().any(|r| r.batch_id == oldest));
    assert!(history.iter().filter(|r| r.applied == 0).count() <= 50);
}

#[cfg(windows)]
#[test]
fn lock_held_before_execute_checked_is_recorded_without_moving_any_file() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Fixture::new();
    f.write("a", "one");
    f.write("b", "two");
    let rows = f.plan(&[("a", "x"), ("b", "y")]);
    let ids = rows
        .iter()
        .map(|(item, _)| {
            (
                item.id.clone(),
                rename_box_lib::win32::file_id(&f.files.join(&item.name)).unwrap(),
            )
        })
        .collect();
    let _lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(f.files.join("b"))
        .unwrap();
    let result = f
        .journal
        .execute_checked("p", "o", &rows, &[], &ids, &|_| {}, &|| false)
        .unwrap();
    assert_eq!(result.outcome, Outcome::RolledBack);
    assert_eq!(result.applied, 0);
    let report = f.journal.operation_rows("o", 0, 2).unwrap();
    assert_eq!(report[0].reason, Some(EntryReason::Dependency));
    assert_eq!(report[1].before, "b");
    assert_eq!(report[1].reason, Some(EntryReason::Locked));
    assert_eq!(f.read("a"), "one");
    assert!(!f.files.join("x").exists());
    assert!(f.journal.recovery_ids().unwrap().is_empty());
}
