use rename_box_lib::{journal::Journal, model::*, state::Session};
use std::{collections::HashMap, fs, path::PathBuf};
use tempfile::tempdir;
use unicode_normalization::UnicodeNormalization;

fn preview(
    session: &mut Session,
    policy: ConflictPolicy,
    rules: Vec<RenameRule>,
) -> RenameBatchPlan {
    session
        .preview(
            SessionKind::Files,
            session.catalog.result.revision,
            session.selection_revision,
            "request".into(),
            rules,
            policy,
        )
        .unwrap()
}

fn prefix() -> RenameRule {
    RenameRule::Insert {
        id: "prefix".into(),
        enabled: true,
        position: InsertPosition::Front,
        index: 0,
        text: "new_".into(),
    }
}

fn run(session: &Session, journal: &Journal) -> ExecutionResult {
    let plan = session.plan.as_ref().unwrap();
    let entries = plan
        .entries()
        .map(|(f, r)| (f.clone(), r.clone()))
        .collect::<Vec<_>>();
    journal
        .execute_checked(
            &plan.header.plan_id,
            "run",
            &entries,
            &plan.rules,
            &plan.identities,
            &|_| {},
            &|| false,
        )
        .unwrap()
}

#[test]
fn preflight_skips_hardlinks_and_canonical_twins_even_outside_the_intake() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path().join("files");
    fs::create_dir(&dir).unwrap();
    let nfc = "영수증.txt";
    let nfd: String = nfc.nfd().collect();
    let normal = dir.join("ordinary.txt");
    let hard = dir.join("linked.txt");
    fs::write(&normal, b"ordinary").unwrap();
    fs::write(&hard, b"linked").unwrap();
    fs::hard_link(&hard, tmp.path().join("outside.txt")).unwrap();
    fs::write(dir.join(nfc), b"NFC").unwrap();
    fs::write(dir.join(&nfd), b"NFD").unwrap();
    let mut session = Session::new(SessionKind::Files).unwrap();
    session
        .replace_roots(vec![normal.clone(), hard.clone(), dir.join(nfc)], false)
        .unwrap();
    assert_eq!(session.catalog.files.len(), 3);
    let plan = preview(&mut session, ConflictPolicy::Block, vec![prefix()]);
    assert_eq!(plan.totals.blocked, 2);
    assert!(!plan.ready);
    let rows = &session.plan.as_ref().unwrap().rows;
    assert!(
        rows.iter()
            .any(|r| r.before == nfc && r.conflicts.contains(&ConflictKind::DuplicateTarget))
    );
    assert!(
        rows.iter()
            .any(|r| r.before == "linked.txt"
                && r.conflicts.contains(&ConflictKind::UnsupportedEntry))
    );

    session.replace_roots(vec![dir.clone()], false).unwrap();
    let automatic = preview(&mut session, ConflictPolicy::AutoResolve, vec![prefix()]);
    assert!(automatic.ready);
    assert_eq!((automatic.totals.skipped, automatic.totals.changed), (3, 1));
    let plan = preview(&mut session, ConflictPolicy::SkipErrors, vec![prefix()]);
    assert!(plan.ready);
    assert_eq!((plan.totals.skipped, plan.totals.changed), (3, 1));
    let rows = &session.plan.as_ref().unwrap().rows;
    for name in [nfc, nfd.as_str()] {
        assert!(rows.iter().any(|r| r.before == name
            && r.status == PreviewStatus::Skipped
            && r.conflicts.contains(&ConflictKind::DuplicateTarget)));
    }
    let result = run(
        &session,
        &Journal::open(&tmp.path().join("journal.sqlite")).unwrap(),
    );
    assert_eq!((result.applied, result.skipped), (1, 3));
    assert_eq!(fs::read(dir.join("new_ordinary.txt")).unwrap(), b"ordinary");
    assert_eq!(fs::read(&hard).unwrap(), b"linked");
    assert_eq!(fs::read(dir.join(nfc)).unwrap(), b"NFC");
    assert_eq!(fs::read(dir.join(&nfd)).unwrap(), b"NFD");
}

fn ids(session: &Session) -> HashMap<String, Id> {
    session
        .catalog
        .files
        .iter()
        .map(|f| (f.name.clone(), f.id.clone()))
        .collect()
}

#[test]
fn swap_and_rescan_keep_manual_order_and_new_files_get_a_distinct_id() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path().join("files");
    fs::create_dir(&dir).unwrap();
    for name in ["1.txt", "2.txt", "excluded.txt"] {
        fs::write(dir.join(name), name).unwrap();
    }
    let mut session = Session::new(SessionKind::Files).unwrap();
    let scan = session.replace_roots(vec![dir.clone()], false).unwrap();
    let original = ids(&session);
    let manual = vec![original["2.txt"].clone(), original["1.txt"].clone()];
    session.select(scan.revision, manual.clone()).unwrap();
    let rule = RenameRule::Sequence {
        id: "sequence".into(),
        enabled: true,
        start: 1,
        step: 1,
        width: 1,
        position: SequencePosition::Replace,
        separator: String::new(),
    };
    assert_eq!(
        preview(&mut session, ConflictPolicy::SkipErrors, vec![rule])
            .totals
            .changed,
        2
    );
    let journal = Journal::open(&tmp.path().join("journal.sqlite")).unwrap();
    assert_eq!(run(&session, &journal).applied, 2);
    let moves: HashMap<PathBuf, PathBuf> = [
        (dir.join("1.txt"), dir.join("2.txt")),
        (dir.join("2.txt"), dir.join("1.txt")),
    ]
    .into();
    session.move_roots(&moves).unwrap();
    let swapped = ids(&session);
    assert_eq!(swapped["1.txt"], original["2.txt"]);
    assert_eq!(swapped["2.txt"], original["1.txt"]);
    assert_eq!(session.selection, manual);
    assert_eq!(fs::read_to_string(dir.join("1.txt")).unwrap(), "2.txt");

    // Keep both objects alive while reusing the former path for a different document.
    fs::rename(dir.join("1.txt"), dir.join("moved.txt")).unwrap();
    fs::write(dir.join("1.txt"), "new content").unwrap();
    session.replace_roots(vec![dir], false).unwrap();
    let refreshed = ids(&session);
    assert_eq!(refreshed["moved.txt"], original["2.txt"]);
    assert_ne!(refreshed["1.txt"], original["1.txt"]);
    assert_ne!(refreshed["1.txt"], original["2.txt"]);
    assert_eq!(
        session.selection,
        [
            manual[0].clone(),
            manual[1].clone(),
            refreshed["1.txt"].clone()
        ]
    );
}
