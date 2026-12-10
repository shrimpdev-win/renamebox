use rename_box_lib::{engine::rules::compile, model::*, preferences};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Barrier,
    thread,
};

fn backups(dir: &Path, prefix: &str) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(prefix)
        })
        .collect()
}

fn custom_preset() -> Preset {
    Preset {
        id: "user".into(),
        name: "사용자 이름".into(),
        built_in: false,
        sort: SortOrder::Manual,
        rules: vec![],
    }
}

#[test]
fn restoring_all_defaults_preserves_the_existing_user_preset_array() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let users_path = dir.join("presets.json");
    let custom = custom_preset();
    let original = serde_json::to_vec(std::slice::from_ref(&custom)).unwrap();
    fs::write(&users_path, &original).unwrap();
    let defaults: Vec<_> = preferences::presets(dir)
        .unwrap()
        .into_iter()
        .filter(|p| p.built_in)
        .collect();
    thread::scope(|scope| {
        for preset in &defaults {
            scope.spawn(move || preferences::delete_preset(dir, &preset.id).unwrap());
        }
    });
    assert_eq!(
        serde_json::to_vec(&preferences::presets(dir).unwrap()).unwrap(),
        original
    );
    let restored = preferences::restore_default_presets(dir).unwrap();
    assert_eq!(restored.len(), 10);
    assert_eq!(restored.iter().filter(|p| p.built_in).count(), 9);
    assert_eq!(serde_json::to_vec(&restored[9..]).unwrap(), original);
    assert_eq!(fs::read(&users_path).unwrap(), original);
    for preset in defaults {
        preferences::delete_preset(dir, &preset.id).unwrap();
    }
    preferences::delete_preset(dir, "user").unwrap();
    assert!(preferences::presets(dir).unwrap().is_empty());
    let restored = preferences::restore_default_presets(dir).unwrap();
    assert_eq!(restored.len(), 9);
    assert!(restored.iter().all(|p| p.built_in));
}

#[test]
fn damaged_hidden_list_is_archived_on_list_or_direct_restore() {
    for direct_restore in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let custom = preferences::save_preset(dir, custom_preset()).unwrap();
        let hidden_path = dir.join("presets-hidden.json");
        let damaged = b"[7]";
        fs::write(&hidden_path, damaged).unwrap();
        let items = if direct_restore {
            preferences::restore_default_presets(dir).unwrap()
        } else {
            let (items, archive) = preferences::presets_with_backup(dir).unwrap();
            assert_eq!(fs::read(archive.unwrap()).unwrap(), damaged);
            items
        };
        assert_eq!(items.iter().filter(|p| p.built_in).count(), 9);
        assert_eq!(items.last().map(|p| &p.id), Some(&custom.id));
        assert!(preferences::presets_with_backup(dir).unwrap().1.is_none());
        let archives = backups(dir, "presets-hidden.corrupt-");
        assert_eq!(archives.len(), 1);
        assert_eq!(fs::read(&archives[0]).unwrap(), damaged);
    }
}

#[test]
fn corrupt_user_presets_do_not_restore_hidden_defaults() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    preferences::delete_preset(dir, "P01").unwrap();
    let damaged = b"broken";
    fs::write(dir.join("presets.json"), damaged).unwrap();
    let (items, backup) = preferences::presets_with_backup(dir).unwrap();
    assert_eq!(items.len(), 8);
    assert!(items.iter().all(|p| p.id != "P01"));
    assert_eq!(fs::read(backup.unwrap()).unwrap(), damaged);
}

#[test]
fn corrupt_presets_are_quarantined_once_even_with_concurrent_access() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let damaged = b"[{\"id\":\xff";
    fs::write(dir.join("presets.json"), damaged).unwrap();
    let gate = Barrier::new(5);
    thread::scope(|scope| {
        let mut readers = Vec::new();
        for _ in 0..4 {
            readers.push(scope.spawn(|| {
                gate.wait();
                preferences::presets_with_backup(dir).unwrap()
            }));
        }
        gate.wait();
        let mut notices = Vec::new();
        for reader in readers {
            let (presets, backup) = reader.join().unwrap();
            notices.extend(backup);
            assert_eq!(presets.len(), 9);
            assert!(
                presets
                    .iter()
                    .enumerate()
                    .all(|(i, p)| p.built_in && p.id == format!("P{:02}", i + 1))
            );
        }
        assert_eq!(notices, backups(dir, "presets.corrupt-"));
    });
    assert!(!dir.join("presets.json").exists());
    let archive = backups(dir, "presets.corrupt-");
    assert_eq!(archive.len(), 1);
    let label = archive[0]
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .strip_prefix("presets.corrupt-")
        .unwrap()
        .strip_suffix(".json")
        .unwrap();
    assert!(label.parse::<i64>().is_ok());
    assert_eq!(fs::read(&archive[0]).unwrap(), damaged);
    preferences::save_preset(dir, custom_preset()).unwrap();
    assert_eq!(preferences::presets(dir).unwrap().len(), 10);
    assert_eq!(fs::read(&archive[0]).unwrap(), damaged);
}

#[test]
fn save_recovers_corrupt_preset_shape_but_preserves_io_failures() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let path = dir.join("presets.json");
    fs::write(&path, b"[{\"name\":42}]").unwrap();
    preferences::save_preset(dir, custom_preset()).unwrap();
    assert_eq!(
        fs::read(&backups(dir, "presets.corrupt-")[0]).unwrap(),
        b"[{\"name\":42}]"
    );
    assert!(
        preferences::presets(dir)
            .unwrap()
            .iter()
            .any(|p| p.id == "user")
    );

    let other = tempfile::tempdir().unwrap();
    fs::create_dir(other.path().join("presets.json")).unwrap();
    let err = preferences::presets(other.path()).unwrap_err();
    assert_eq!(err.code, ErrorCode::Io);
    assert!(other.path().join("presets.json").is_dir());
    assert!(backups(other.path(), "presets.corrupt-").is_empty());
}

#[test]
fn partial_settings_keep_explicit_fields_and_reject_newer_versions() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let path = dir.join("settings.json");
    let partial = br#"{"theme":"dark","language":"ja","includeSubfolders":true}"#;
    fs::write(&path, partial).unwrap();
    let settings = preferences::settings(dir).unwrap();
    assert_eq!(settings.schema_version, 1);
    assert_eq!(settings.theme, ThemeMode::Dark);
    assert_eq!(settings.language, Language::Ja);
    assert!(settings.include_subfolders);
    assert_eq!(settings.conflict_policy, ConflictPolicy::AutoResolve);
    assert_eq!(fs::read(&path).unwrap(), partial);
    assert!(backups(dir, "settings.corrupt-").is_empty());

    let newer = br#"{"schemaVersion":99,"language":"ja"}"#;
    fs::write(&path, newer).unwrap();
    let err = preferences::settings(dir).unwrap_err();
    assert_eq!(err.params["schemaVersion"], 99);
    assert_eq!(fs::read(&path).unwrap(), newer);
}

fn replacement(find: &str, text: &str, regex: bool) -> RenameRule {
    RenameRule::Replace {
        id: "edit".into(),
        enabled: true,
        find: find.into(),
        replacement: text.into(),
        regex,
        case_sensitive: true,
        match_mode: ReplaceMatch::All,
    }
}

#[test]
fn empty_find_reports_distinct_localizable_reason_for_both_search_modes() {
    for regex in [false, true] {
        let err = compile(&[replacement("", "new", regex)]).err().unwrap();
        assert_eq!(err.code, ErrorCode::InvalidRule);
        assert_eq!(err.rule_id.as_deref(), Some("edit"));
        assert_eq!(err.params["reason"], "emptyFind");
    }
    let err = compile(&[replacement("(", "", true)]).err().unwrap();
    assert_eq!(err.code, ErrorCode::InvalidRule);
    assert!(!err.params.contains_key("reason"));
}

#[test]
fn invalid_capture_carries_the_entered_group_number_or_name() {
    for (text, label) in [
        ("$91", "91"),
        ("${missing}", "missing"),
        ("${incomplete", "incomplete"),
        ("${}", "${}"),
        ("${", "${"),
    ] {
        let err = compile(&[replacement("(x)", text, true)]).err().unwrap();
        assert_eq!(err.code, ErrorCode::InvalidCapture);
        assert_eq!(err.rule_id.as_deref(), Some("edit"));
        assert_eq!(err.params["group"], label);
    }
}
