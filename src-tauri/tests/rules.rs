use rename_box_lib::engine::{
    diff::segments,
    preview::{evaluate, page, totals},
    rules::split_name,
};
use rename_box_lib::model::*;
use chrono::NaiveDate;
use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

#[test]
fn held_preflight_source_keeps_its_name_reserved() {
    use rename_box_lib::engine::preview::evaluate_compact_checked;
    let files = [file("a"), file("b")];
    let rules = [
        rule(
            "first",
            json!({"type":"replace","regex":false,"find":"b","replacement":"c","caseSensitive":true,"match":"all"}),
        ),
        rule(
            "second",
            json!({"type":"replace","regex":false,"find":"a","replacement":"b","caseSensitive":true,"match":"all"}),
        ),
    ];
    let hard = std::collections::HashMap::from([("b".to_string(), ConflictKind::Locked)]);
    for (policy, status, name) in [
        (ConflictPolicy::AutoResolve, PreviewStatus::Changed, "b (2)"),
        (ConflictPolicy::SkipErrors, PreviewStatus::Skipped, "b"),
        (ConflictPolicy::Block, PreviewStatus::Blocked, "b"),
    ] {
        let rows = evaluate_compact_checked(&files, &rules, policy, &[], date(), &hard).unwrap();
        assert_eq!(rows[0].status, status);
        assert_eq!(rows[0].after.as_deref(), Some(name));
        assert!(rows[1].conflicts.contains(&ConflictKind::Locked));
    }
}

#[test]
fn compact_plan_only_materializes_requested_details() {
    use rename_box_lib::engine::preview::{
        compact_page, compact_totals, evaluate_compact, trace_for,
    };
    let files: Vec<_> = (0..10_000)
        .map(|i| file(&format!("report_{i}.pdf")))
        .collect();
    let rules = [rule(
        "version",
        json!({"type":"replaceAllName","text":"report"}),
    )];
    let rows = evaluate_compact(&files, &rules, ConflictPolicy::AutoResolve, &[], date()).unwrap();
    let (counts, _) = compact_totals(&rows);
    assert_eq!((counts.changed, counts.auto_resolved), (10_000, 9_999));
    assert!(rows.iter().all(|r| r.diff.is_empty()));
    assert_eq!(rows[9_999].after.as_deref(), Some("report (10000).pdf"));
    let page = compact_page(&rows, None, None, Some("10000"), true, 0, 1);
    assert_eq!(page.count, 1);
    assert!(!page.rows[0].diff.is_empty());
    let trace = trace_for(&files[9_999], 9_999, &rows[9_999], &rules, date()).unwrap();
    assert_eq!(trace.len(), 2);
    assert_eq!(trace.last().unwrap().after, "report (10000).pdf");
}

fn date() -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, 4).unwrap()
}
fn file(name: &str) -> FileItem {
    FileItem {
        id: name.to_owned(),
        name: name.to_owned(),
        folder_ids: vec![],
        storage: Storage::Ntfs,
        display_parent: "C:\\test".into(),
        size_bytes: "1".into(),
        modified_at_ms: Some(0),
        created_at_ms: Some(0),
        exif_date: Some("2025-02-03".into()),
        exif_state: ExifState::Found,
    }
}
fn rule(id: &str, mut val: Value) -> RenameRule {
    val["id"] = json!(id);
    if val.get("enabled").is_none() {
        val["enabled"] = json!(true);
    }
    serde_json::from_value(val).unwrap()
}
fn renamed(name: &str, r: Value) -> String {
    evaluate(
        &[file(name)],
        &[rule("r", r)],
        ConflictPolicy::Block,
        &[],
        date(),
    )
    .unwrap()[0]
        .0
        .after
        .clone()
        .unwrap()
}
#[test]
fn rule_variants_and_extension_boundaries() {
    let cases = [
        (
            "abc.MOV",
            json!({"type":"date","source":"today","format":"YY-MM-DD","separator":"_","side":"prefix"}),
            "26-12-04_abc.MOV",
        ),
        (
            "abc.MOV",
            json!({"type":"fixedDate","date":"2024-02-29","confirmOnPresetLoad":true,"format":"YYYYMMDD","separator":"-","side":"suffix"}),
            "abc-20240229.MOV",
        ),
        ("후👨‍👧.txt", json!({"type":"trimEnd","count":1}), "후.txt"),
        (
            "a.b.c",
            json!({"type":"replaceAllName","text":"요약"}),
            "요약.c",
        ),
        ("한.txt", json!({"type":"normalizeNfc"}), "한.txt"),
        (
            "abc",
            json!({"type":"sequence","start":12,"step":2,"width":4,"position":"prefix","separator":"_"}),
            "0012_abc",
        ),
        (
            "fOOfoo",
            json!({"type":"replace","find":"foo","replacement":"$5","regex":false,"caseSensitive":false,"match":"first"}),
            "$5foo",
        ),
        (
            "한👩‍🚀글.png",
            json!({"type":"insert","position":"index","index":2,"text":"!"}),
            "한👩‍🚀!글.png",
        ),
        (
            "한👩‍🚀글.png",
            json!({"type":"remove","index":1,"count":1}),
            "한글.png",
        ),
        (
            "ab(c(d)e)f.txt",
            json!({"type":"removeParentheses"}),
            "abf.txt",
        ),
        (
            " A   B .png",
            json!({"type":"whitespace","replacement":"_","trimEdges":true}),
            "A_B.png",
        ),
        (
            "a#b!c",
            json!({"type":"mapChars","characters":"#!","replacement":"_"}),
            "a_b_c",
        ),
        (
            "DON'T_use-up.pdf",
            json!({"type":"letterCase","style":"title"}),
            "Don't_Use-Up.pdf",
        ),
        (".env", json!({"type":"extension","action":"upper"}), ".env"),
        (
            "a.tar.gz",
            json!({"type":"extensionSet","value":".ZIP"}),
            "a.tar.ZIP",
        ),
    ];
    for (name, r, expected) in cases {
        assert_eq!(renamed(name, r), expected);
    }
    assert_eq!(split_name("1. 개요 DRAFT"), ("1. 개요 DRAFT", ""));
}
fn regex_rule(pattern: &str, repl: &str) -> RenameRule {
    rule(
        "regex",
        json!({"type":"replace","find":pattern,"replacement":repl,"regex":true,"caseSensitive":true,"match":"all"}),
    )
}
#[test]
fn replacement_references_and_literal_dollars() {
    for (repl, expected) in [
        ("$1_$2", "2026_11"),
        ("$price", "$price"),
        ("$글자", "$글자"),
        ("$", "$"),
        ("$$1", "$1"),
        ("${year}", "2026"),
        ("${2}$0", "112026-11"),
    ] {
        let rows = evaluate(
            &[file("2026-11")],
            &[regex_rule(r"(?P<year>\d{4})-(\d{2})", repl)],
            ConflictPolicy::Block,
            &[],
            date(),
        )
        .unwrap();
        assert_eq!(rows[0].0.after.as_deref(), Some(expected));
    }
    for wrong in ["$2", "${nope}", "${", "${}"] {
        let err = evaluate(
            &[file("abc")],
            &[regex_rule("(abc)", wrong)],
            ConflictPolicy::Block,
            &[],
            date(),
        )
        .unwrap_err();
        assert_eq!(
            (err.code, err.rule_id.as_deref()),
            (ErrorCode::InvalidCapture, Some("regex"))
        );
    }
}
#[test]
fn captures_and_unmatched_parts_keep_original_normalization() {
    let nfd: String = "한".nfd().collect();
    let input = format!("{nfd}표{nfd}.txt");
    let rows = evaluate(
        &[file(&input)],
        &[regex_rule("(한)표", "$1장")],
        ConflictPolicy::Block,
        &[],
        date(),
    )
    .unwrap();
    assert_eq!(
        rows[0].0.after.as_deref(),
        Some(format!("{nfd}장{nfd}.txt").as_str())
    );
    assert_eq!(page(&rows, None, None, Some("한장"), false, 0, 1).count, 1);
}
#[test]
fn multi_segment_utf16_diff() {
    let d = segments("영수증.pdf", "2026-12-04_영수증_01.pdf");
    assert_eq!(
        d,
        vec![
            DiffSegment {
                before_start: 0,
                before_end: 0,
                after_start: 0,
                after_end: 11
            },
            DiffSegment {
                before_start: 3,
                before_end: 3,
                after_start: 14,
                after_end: 17
            }
        ]
    );
    assert_eq!(
        segments("😀회이록.pdf", "😀회의록.pdf"),
        vec![DiffSegment {
            before_start: 3,
            before_end: 4,
            after_start: 3,
            after_end: 4
        }]
    );
}
#[test]
fn policies_for_collisions_and_linked_skips() {
    let files = [file("a"), file("b"), file("c"), file("other")];
    let cases = [("a", "x"), ("b", "a"), ("c", "b"), ("other", "ok")];
    let rules:Vec<_>=cases.iter().map(|(from,to)|rule(from,json!({"type":"replace","find":format!("^{from}$"),"replacement":to,"regex":true,"caseSensitive":true,"match":"all"}))).collect();
    let disk = vec![("C:\\test".to_owned(), "X".to_owned())];
    for policy in [
        ConflictPolicy::Block,
        ConflictPolicy::SkipErrors,
        ConflictPolicy::AutoResolve,
    ] {
        let rows = evaluate(&files, &rules, policy, &disk, date()).unwrap();
        let (counts, _) = totals(&rows);
        match policy {
            ConflictPolicy::Block => assert_eq!(counts.blocked, 3),
            ConflictPolicy::SkipErrors => assert_eq!((counts.skipped, counts.changed), (3, 1)),
            ConflictPolicy::AutoResolve => {
                assert_eq!((counts.changed, counts.auto_resolved), (4, 1));
                assert_eq!(rows[0].0.after.as_deref(), Some("x (2)"));
                assert_eq!(rows[0].1.last().unwrap().kind, TraceKind::AutoResolve);
                assert_eq!(
                    page(
                        &rows,
                        Some(PreviewStatus::Changed),
                        None,
                        Some("x ("),
                        true,
                        0,
                        10
                    )
                    .count,
                    1
                );
            }
        }
    }
}
#[test]
fn validates_devices_truncation_and_empty_stems() {
    let ext = "x".repeat(251);
    let near_limit = file(&format!("f.{ext}"));
    let truncate = rule("r", json!({"type":"replaceAllName","text":"CONX"}));
    let fitting = evaluate(
        &[near_limit],
        &[truncate],
        ConflictPolicy::AutoResolve,
        &[],
        date(),
    )
    .unwrap();
    assert_eq!(
        fitting[0].0.after.as_deref(),
        Some(format!("CO_.{ext}").as_str())
    );
    assert!(fitting[0].0.conflicts.is_empty());
    for (proposal, result) in [
        ("CON.tar", "CON_.tar.pdf"),
        ("COM¹", "COM¹_.pdf"),
        ("CONIN$", "CONIN$_.pdf"),
        ("", "untitled.pdf"),
        ("a:?b", "a__b.pdf"),
    ] {
        let r = rule("r", json!({"type":"replaceAllName","text":proposal}));
        let rows = evaluate(
            &[file("f.pdf")],
            &[r],
            ConflictPolicy::AutoResolve,
            &[],
            date(),
        )
        .unwrap();
        assert_eq!(rows[0].0.after.as_deref(), Some(result));
        assert!(!rows[0].0.auto_resolved.is_empty());
    }
    let long = "😀".repeat(180);
    let rows = evaluate(
        &[file("a.pdf"), file("b.pdf")],
        &[rule("r", json!({"type":"replaceAllName","text":long}))],
        ConflictPolicy::AutoResolve,
        &[],
        date(),
    )
    .unwrap();
    for (r, _) in &rows {
        let name = r.after.as_ref().unwrap();
        assert!(name.ends_with(".pdf") && name.encode_utf16().count() <= 255);
    }
    assert!(rows[1].0.after.as_deref().unwrap().ends_with(" (2).pdf"));
}
#[test]
fn verified_dates_warnings_and_disabled_trace() {
    let mut photo = file("a.jpg");
    photo.exif_date = None;
    let rules = [
        rule(
            "date",
            json!({"type":"date","source":"exif","format":"YYYY-MM-DD","side":"prefix","separator":"_"}),
        ),
        rule(
            "off",
            json!({"type":"fixedDate","enabled":false,"date":"","confirmOnPresetLoad":true,"format":"","side":"prefix","separator":"_"}),
        ),
        rule("ext", json!({"type":"extensionSet","value":"png"})),
    ];
    let r = evaluate(
        std::slice::from_ref(&photo),
        &rules,
        ConflictPolicy::Block,
        &[],
        date(),
    )
    .unwrap();
    assert!(
        r[0].0.warnings.contains(&WarningKind::ExifFallback)
            && r[0].0.warnings.contains(&WarningKind::ExtensionChange)
    );
    assert!(!r[0].1[1].enabled);
    assert_eq!(
        page(
            &r,
            None,
            Some(WarningKind::ExtensionChange),
            Some(".PNG"),
            false,
            1,
            1
        )
        .count,
        1
    );
    photo.modified_at_ms = None;
    let r = evaluate(&[photo], &rules, ConflictPolicy::SkipErrors, &[], date()).unwrap();
    assert_eq!(r[0].0.conflicts, vec![ConflictKind::UnavailableMetadata]);
}
