use crate::model::*;
use serde::{Serialize, de::DeserializeOwned};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

fn io_error(e: io::Error) -> AppError {
    AppError::simple(ErrorCode::Io).with_os_code(e.raw_os_error())
}

fn read<T: DeserializeOwned + Default>(path: &Path) -> Result<T, AppError> {
    match File::open(path) {
        Ok(file) => serde_json::from_reader(file).map_err(|error| {
            if error.is_io() {
                return io_error(error.into());
            }
            AppError::simple(ErrorCode::InvalidInput).with_param(
                "file",
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .as_ref(),
            )
        }),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(io_error(e)),
    }
}

fn write<T: Serialize>(path: &Path, value: &T) -> Result<(), AppError> {
    let temp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let result = (|| -> io::Result<()> {
        let mut f = File::create_new(&temp)?;
        serde_json::to_writer_pretty(&mut f, value)?;
        f.write_all(b"\n")?;
        f.sync_all()?;
        drop(f);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(io_error)
}

fn preferences_lock(dir: &Path) -> io::Result<File> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("preferences.lock"))?;
    lock.lock()?;
    Ok(lock)
}

fn locked<T>(dir: &Path, f: impl FnOnce() -> Result<T, AppError>) -> Result<T, AppError> {
    let _guard = preferences_lock(dir).map_err(io_error)?;
    f()
}

pub fn settings(dir: &Path) -> Result<AppSettings, AppError> {
    let path = dir.join("settings.json");
    let settings: AppSettings = match read(&path) {
        Ok(settings) => settings,
        Err(e) if e.code == ErrorCode::InvalidInput => {
            locked(dir, || match read::<AppSettings>(&path) {
                Ok(settings) => Ok(settings),
                Err(e) if e.code == ErrorCode::InvalidInput => {
                    let backup = dir.join(format!("settings.corrupt-{}.json", Uuid::new_v4()));
                    fs::copy(&path, &backup).map_err(io_error)?;
                    let fallback = AppSettings::default();
                    write(&path, &fallback)?;
                    eprintln!(
                        "Restored default settings; original settings preserved at {}",
                        backup.display()
                    );
                    Ok(fallback)
                }
                Err(e) => Err(e),
            })?
        }
        Err(e) => return Err(e),
    };
    if settings.schema_version != 1 {
        return Err(AppError::simple(ErrorCode::InvalidInput)
            .with_param("schemaVersion", settings.schema_version));
    }
    Ok(settings)
}
pub fn save_settings(dir: &Path, value: AppSettings) -> Result<AppSettings, AppError> {
    if value.schema_version != 1 {
        return Err(AppError::simple(ErrorCode::InvalidInput));
    }
    locked(dir, || {
        write(&dir.join("settings.json"), &value)?;
        Ok(value)
    })
}

fn builtins() -> Vec<Preset> {
    use serde_json::{Value, json};
    let seq = |position: &str, width: u32, separator: &str| json!({"type":"sequence","start":1,"step":1,"width":width,"position":position,"separator":separator});
    let date = |source: &str, format: &str, side: &str| json!({"type":"date","source":source,"format":format,"side":side,"separator":"_"});
    let spaces =
        |replacement: &str| json!({"type":"whitespace","replacement":replacement,"trimEdges":true});
    let lower_ext = || json!({"type":"extension","action":"lower"});
    let specs: [(&str, Vec<Value>); 9] = [
        (
            "제출서류 날짜+순번",
            vec![date("today", "YYYY-MM-DD", "prefix"), seq("suffix", 2, "_")],
        ),
        (
            "사진 날짜+순번",
            vec![seq("replace", 3, ""), date("exif", "YYYYMMDD", "prefix")],
        ),
        (
            "유튜브 클립 정리",
            vec![
                seq("replace", 3, ""),
                json!({"type":"insert","position":"front","index":0,"text":"인터뷰_"}),
                json!({"type":"fixedDate","date":chrono::Local::now().date_naive().to_string(),"confirmOnPresetLoad":true,"format":"YYYYMMDD","side":"prefix","separator":"_"}),
            ],
        ),
        (
            "보고서 버전 정리",
            vec![
                json!({"type":"replace","find":"_(v[0-9]+|진짜최종|최종)$","replacement":"_v03","regex":true,"caseSensitive":false,"match":"all"}),
            ],
        ),
        (
            "공백→밑줄+소문자",
            vec![
                spaces("_"),
                json!({"type":"letterCase","style":"lower"}),
                lower_ext(),
            ],
        ),
        (
            "수정일 보관",
            vec![date("modified", "YYYY-MM-DD", "suffix")],
        ),
        ("발표 슬라이드 순번", vec![seq("prefix", 2, "-")]),
        (
            "괄호 메모 지우기",
            vec![json!({"type":"removeParentheses"}), spaces(" ")],
        ),
        ("확장자 소문자 통일", vec![lower_ext()]),
    ];
    specs
        .into_iter()
        .enumerate()
        .map(|(i, (name, rs))| {
            let id = format!("P{:02}", i + 1);
            let rules = rs
                .into_iter()
                .enumerate()
                .map(|(n, mut v)| {
                    v["id"] = json!(format!("{id}-{}", n + 1));
                    v["enabled"] = json!(true);
                    serde_json::from_value(v).expect("built-in rule conforms to model")
                })
                .collect();
            Preset {
                id,
                name: name.into(),
                built_in: true,
                sort: SortOrder::Name {
                    direction: SortDirection::Asc,
                },
                rules,
            }
        })
        .collect()
}

// Callers hold the preferences lock so concurrent readers/writers quarantine
// the bad version once and never move a newly saved, valid file.
fn read_preset_list_locked<T: DeserializeOwned>(
    path: &Path,
) -> Result<(Vec<T>, Option<PathBuf>), AppError> {
    match read(path) {
        Ok(items) => Ok((items, None)),
        Err(e) if e.code == ErrorCode::InvalidInput => {
            let mut timestamp = chrono::Utc::now().timestamp_millis();
            loop {
                let backup = path.with_extension(format!("corrupt-{timestamp}.json"));
                if !backup.try_exists().map_err(io_error)? {
                    fs::rename(path, &backup).map_err(io_error)?;
                    eprintln!("Preserved damaged preset list at {}", backup.display());
                    return Ok((Vec::new(), Some(backup)));
                }
                timestamp += 1;
            }
        }
        Err(e) => Err(e),
    }
}

pub fn presets(dir: &Path) -> Result<Vec<Preset>, AppError> {
    presets_with_backup(dir).map(|(items, _)| items)
}

pub fn presets_with_backup(dir: &Path) -> Result<(Vec<Preset>, Option<PathBuf>), AppError> {
    match preferences_lock(dir) {
        Ok(_guard) => preset_catalog_locked(dir, false),
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::PermissionDenied | io::ErrorKind::NotFound
            ) =>
        {
            // Healthy preferences remain readable in a read-only profile.
            let users = read(&dir.join("presets.json"))?;
            let hidden: Vec<String> = read(&dir.join("presets-hidden.json"))?;
            Ok((visible_presets(users, &hidden), None))
        }
        Err(e) => Err(io_error(e)),
    }
}

fn visible_presets(users: Vec<Preset>, hidden: &[String]) -> Vec<Preset> {
    let mut result = builtins();
    result.retain(|preset| !hidden.contains(&preset.id));
    result.extend(users);
    result
}

fn preset_catalog_locked(
    dir: &Path,
    restore_defaults: bool,
) -> Result<(Vec<Preset>, Option<PathBuf>), AppError> {
    let (users, user_backup) = read_preset_list_locked(&dir.join("presets.json"))?;
    let hidden_path = dir.join("presets-hidden.json");
    let (mut hidden, hidden_backup) = read_preset_list_locked(&hidden_path)?;
    if restore_defaults && !hidden.is_empty() {
        hidden.clear();
        write(&hidden_path, &hidden)?;
    }
    Ok((
        visible_presets(users, &hidden),
        user_backup.or(hidden_backup),
    ))
}

pub fn restore_default_presets(dir: &Path) -> Result<Vec<Preset>, AppError> {
    locked(dir, || {
        preset_catalog_locked(dir, true).map(|(items, _)| items)
    })
}

pub fn save_preset(dir: &Path, mut preset: Preset) -> Result<Preset, AppError> {
    if preset.built_in || builtins().iter().any(|p| p.id == preset.id) {
        return Err(AppError::simple(ErrorCode::Forbidden));
    }
    if preset.name.trim().is_empty() || preset.name.len() > 1024 || preset.rules.len() > 64 {
        return Err(AppError::simple(ErrorCode::InvalidInput));
    }
    crate::engine::rules::compile(&preset.rules)?;
    if preset.id.is_empty() {
        preset.id = Uuid::new_v4().to_string();
    }
    for rule in &mut preset.rules {
        if let RenameRule::FixedDate {
            confirm_on_preset_load,
            ..
        } = rule
        {
            *confirm_on_preset_load = true;
        }
    }
    locked(dir, || {
        let path = dir.join("presets.json");
        let (mut items, _) = read_preset_list_locked::<Preset>(&path)?;
        if let Some(item) = items.iter_mut().find(|p| p.id == preset.id) {
            *item = preset.clone();
        } else {
            items.push(preset.clone());
        }
        write(&path, &items)?;
        Ok(preset)
    })
}
pub fn delete_preset(dir: &Path, id: &str) -> Result<(), AppError> {
    locked(dir, || {
        if builtins().iter().any(|preset| preset.id == id) {
            let path = dir.join("presets-hidden.json");
            let (mut hidden, _) = read_preset_list_locked::<String>(&path)?;
            if !hidden.iter().any(|item| item == id) {
                hidden.push(id.to_owned());
                write(&path, &hidden)?;
            }
            return Ok(());
        }
        let path = dir.join("presets.json");
        let (mut items, _) = read_preset_list_locked::<Preset>(&path)?;
        items.retain(|p| p.id != id);
        write(&path, &items)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deleted_defaults_stay_hidden_until_restored() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for id in ["P01", "P02", "P01"] {
            delete_preset(root, id).unwrap();
        }
        assert_eq!(
            read::<Vec<String>>(&root.join("presets-hidden.json")).unwrap(),
            ["P01", "P02"]
        );
        let ids = |list: Vec<Preset>| list.into_iter().map(|p| p.id).collect::<Vec<_>>();
        assert_eq!(
            ids(presets(root).unwrap()),
            ["P03", "P04", "P05", "P06", "P07", "P08", "P09"]
        );
        let restored = ids(restore_default_presets(root).unwrap());
        assert_eq!(restored, ids(builtins()));
        assert_eq!(restored, ids(presets(root).unwrap()));
        assert_eq!(restored, ids(restore_default_presets(root).unwrap()));
    }

    #[test]
    fn preferences_survive_restart() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(settings(root).unwrap().language, Language::System);
        let all = presets(root).unwrap();
        assert_eq!(all.len(), 9);
        assert!(save_preset(root, all[0].clone()).is_err());
        let mut user = all[2].clone();
        user.built_in = false;
        user.id = "test".into();
        user.name = "내 프리셋".into();
        save_preset(root, user).unwrap();
        assert_eq!(presets(root).unwrap().len(), 10);
        delete_preset(root, "test").unwrap();
        let value = AppSettings {
            language: Language::Ja,
            ..AppSettings::default()
        };
        save_settings(root, value).unwrap();
        assert_eq!(settings(root).unwrap().language, Language::Ja);
    }
}
