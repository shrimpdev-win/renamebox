use crate::{model::*, win32};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, Metadata};
use std::hash::{BuildHasher, Hash, RandomState};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};

pub const FILE_LIMIT: usize = 10_000;
const DEPTH_LIMIT: usize = 32;

#[derive(Clone, Debug)]
pub struct Catalog {
    pub files: Vec<FileItem>,
    pub folders: Vec<FolderNode>,
    pub result: ScanResult,
    pub(crate) info: HashMap<PathBuf, Option<win32::FileInfo>>,
}

impl Catalog {
    /// Weak storage identifies files by an approved transition or by the same
    /// path and recorded metadata. A reused source path never inherits a moved ID.
    pub(crate) fn inherit_weak_ids(&mut self, previous: &Self, moves: &HashMap<PathBuf, PathBuf>) {
        let by_path: HashMap<_, _> = previous
            .files
            .iter()
            .filter(|f| f.storage != Storage::Ntfs)
            .map(|f| (Path::new(&f.display_parent).join(&f.name), f))
            .collect();
        if by_path.is_empty() {
            return;
        }
        let reverse: HashMap<_, _> = moves.iter().map(|(src, dst)| (dst, src)).collect();
        for file in self.files.iter_mut().filter(|f| f.storage != Storage::Ntfs) {
            let path = Path::new(&file.display_parent).join(&file.name);
            let source = reverse.get(&path);
            if source.is_none() && moves.contains_key(&path) {
                continue;
            }
            let Some(old) = by_path.get(source.copied().unwrap_or(&path)) else {
                continue;
            };
            let matches = old.created_at_ms == file.created_at_ms
                && old.modified_at_ms == file.modified_at_ms
                && old.size_bytes == file.size_bytes;
            if old.storage == file.storage && (source.is_some() || matches) {
                file.id.clone_from(&old.id);
            }
        }
    }
}

fn opaque_id<T: Hash + ?Sized>(kind: &str, key: &T) -> Id {
    static KEYS: LazyLock<[RandomState; 2]> =
        LazyLock::new(|| [RandomState::new(), RandomState::new()]);
    let first = KEYS[0].hash_one((kind, key));
    let second = KEYS[1].hash_one((kind, key));
    format!("{kind}-{first:016x}{second:016x}")
}

pub fn folder_id(path: &Path) -> Id {
    opaque_id("folder", path)
}

pub(crate) fn epoch_ms(time: SystemTime) -> Option<i64> {
    match time.duration_since(UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_millis()).ok(),
        Err(e) => i64::try_from(e.duration().as_millis()).ok()?.checked_neg(),
    }
}

fn internal_path(path: &Path, data_dir: Option<&Path>) -> bool {
    if path.components().any(|component| {
        component
            .as_os_str()
            .to_string_lossy()
            .to_ascii_lowercase()
            .starts_with(".__br_tmp_")
    }) {
        return true;
    }
    data_dir.is_some_and(|dir| {
        #[cfg(windows)]
        {
            path.ancestors()
                .any(|ancestor| ancestor.as_os_str().eq_ignore_ascii_case(dir.as_os_str()))
        }
        #[cfg(not(windows))]
        {
            path.starts_with(dir)
        }
    })
}

pub fn validate_ancestry(path: &Path) -> Result<(), ScanNoticeReason> {
    if !path.is_absolute()
        || path.to_str().is_none()
        || path.components().any(|c| c == Component::ParentDir)
    {
        return Err(ScanNoticeReason::Unsupported);
    }
    for ancestor in path.ancestors() {
        let meta = ancestor
            .symlink_metadata()
            .map_err(|_| ScanNoticeReason::Unreadable)?;
        if win32::unsafe_reparse(ancestor, &meta) {
            return Err(ScanNoticeReason::Reparse);
        }
    }
    Ok(())
}

fn supported_image(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|s| {
            ["jpeg", "jpg", "heic", "heif"]
                .iter()
                .any(|ext| s.eq_ignore_ascii_case(ext))
        })
}

struct Scan {
    limit: usize,
    files: Vec<FileItem>,
    single_link_ids: HashSet<(u64, u64)>,
    info: HashMap<PathBuf, Option<win32::FileInfo>>,
    folders: BTreeMap<PathBuf, FolderNode>,
    volume_by_parent: HashMap<PathBuf, Option<Storage>>,
    truncated: BTreeSet<PathBuf>,
    notices: Vec<ScanNotice>,
    data_dir: Option<PathBuf>,
}

impl Scan {
    fn notice(&mut self, path: &Path, reason: ScanNoticeReason) {
        self.notices.push(ScanNotice {
            display_path: path.to_string_lossy().into_owned(),
            reason,
        });
    }

    fn classify(&mut self, path: &Path, meta: &Metadata) -> Option<Storage> {
        if win32::cloud_tag(path, meta) || win32::known_cloud_root(path) {
            return Some(Storage::OneDrive);
        }
        let dir = if meta.is_dir() { path } else { path.parent()? };
        *self
            .volume_by_parent
            .entry(dir.into())
            .or_insert_with(|| win32::volume_storage(dir))
    }

    fn folder(&mut self, path: &Path, storage: Storage) {
        self.folders
            .entry(path.into())
            .or_insert_with(|| FolderNode {
                id: folder_id(path),
                parent_id: None,
                display_path: path.to_string_lossy().into_owned(),
                storage,
                file_count: 0,
                truncated: false,
            });
    }

    fn add_file(&mut self, path: &Path, meta: &Metadata, storage: Storage) -> bool {
        if self.info.contains_key(path) {
            return true;
        }
        let (Some(parent), Some(name)) = (path.parent(), path.file_name().and_then(|v| v.to_str()))
        else {
            self.notice(path, ScanNoticeReason::Unsupported);
            return true;
        };
        let info = win32::file_info(path);
        let id = match (storage, info) {
            (Storage::Ntfs, Some(info)) if info.links == 1 => {
                let key = (info.volume, info.index);
                if !self.single_link_ids.insert(key) {
                    return true;
                }
                opaque_id("file", &key)
            }
            (Storage::Ntfs, Some(info)) => opaque_id("entry", &(info.volume, info.index, path)),
            _ => uuid::Uuid::new_v4().to_string(),
        };
        if self.files.len() == self.limit {
            self.notice(path, ScanNoticeReason::Limit);
            return false;
        }
        self.info.insert(path.to_path_buf(), info);
        self.folder(parent, storage);
        self.files.push(FileItem {
            id,
            name: name.into(),
            folder_ids: Vec::new(),
            storage,
            display_parent: parent.to_string_lossy().into_owned(),
            size_bytes: meta.len().to_string(),
            modified_at_ms: meta.modified().ok().and_then(epoch_ms),
            created_at_ms: meta.created().ok().and_then(epoch_ms),
            exif_date: None,
            exif_state: if win32::online_only(meta) {
                ExifState::Unreadable
            } else if supported_image(path) {
                ExifState::Pending
            } else {
                ExifState::Missing
            },
        });
        true
    }

    fn inspect(&mut self, path: &Path) -> Option<(Metadata, Storage)> {
        if internal_path(path, self.data_dir.as_deref()) || path.to_str().is_none() {
            self.notice(path, ScanNoticeReason::Unsupported);
            return None;
        }
        let Ok(meta) = path.symlink_metadata() else {
            self.notice(path, ScanNoticeReason::Unreadable);
            return None;
        };
        if win32::unsafe_reparse(path, &meta) {
            self.notice(path, ScanNoticeReason::Reparse);
            return None;
        }
        if !meta.is_dir() && !meta.is_file() {
            self.notice(path, ScanNoticeReason::Unsupported);
            return None;
        }
        let Some(storage) = self.classify(path, &meta) else {
            self.notice(path, ScanNoticeReason::Unsupported);
            return None;
        };
        Some((meta, storage))
    }

    fn finish(mut self, revision: u32) -> Catalog {
        let ids: HashMap<_, _> = self
            .folders
            .iter()
            .map(|(path, f)| (path.clone(), f.id.clone()))
            .collect();
        for (path, folder) in &mut self.folders {
            folder.parent_id = path.parent().and_then(|p| ids.get(p)).cloned();
            folder.truncated = self.truncated.contains(path);
        }
        for file in &mut self.files {
            for parent in Path::new(&file.display_parent).ancestors() {
                if let Some(folder) = self.folders.get_mut(parent) {
                    file.folder_ids.push(folder.id.clone());
                    folder.file_count += 1;
                }
            }
        }
        let result = ScanResult {
            revision,
            count: self.files.len() as u32,
            truncated: !self.truncated.is_empty(),
            roots_truncated: self.truncated.iter().map(|path| folder_id(path)).collect(),
            notices: self.notices,
        };
        Catalog {
            info: self.info,
            files: self.files,
            folders: self.folders.into_values().collect(),
            result,
        }
    }
}

/// Enumerate only the native intake paths. Directory membership is rebuilt after
/// deduplication so a selected nested directory and a separately picked file coexist.
pub fn scan(
    roots: &[PathBuf],
    include_subfolders: bool,
    revision: u32,
) -> Result<Catalog, AppError> {
    scan_limited(roots, include_subfolders, revision, FILE_LIMIT, &[])
}

pub fn scan_added(
    roots: &[PathBuf],
    include_subfolders: bool,
    revision: u32,
    previous: &Catalog,
) -> Result<Catalog, AppError> {
    scan_limited(
        roots,
        include_subfolders,
        revision,
        FILE_LIMIT,
        &previous.files,
    )
}

fn scan_limited(
    roots: &[PathBuf],
    include_subfolders: bool,
    revision: u32,
    limit: usize,
    previous: &[FileItem],
) -> Result<Catalog, AppError> {
    let mut scan = Scan {
        limit,
        files: Vec::new(),
        single_link_ids: HashSet::new(),
        info: HashMap::new(),
        folders: BTreeMap::new(),
        volume_by_parent: HashMap::new(),
        truncated: BTreeSet::new(),
        notices: Vec::new(),
        data_dir: std::env::var_os("LOCALAPPDATA")
            .map(|dir| PathBuf::from(dir).join("RenameBox")),
    };
    let mut current = BTreeSet::new();
    let mut selected_dirs = BTreeSet::new();
    let mut visited = HashSet::new();
    let roots: BTreeSet<&Path> = roots.iter().map(PathBuf::as_path).collect();
    // Pin eligible previous entries before considering new paths. Authority still
    // comes from the current native roots and every pinned source is inspected again.
    let mut checked_parents = HashMap::new();
    for file in previous {
        let parent = Path::new(&file.display_parent);
        let path = parent.join(&file.name);
        let matching_root = parent
            .ancestors()
            .take(if include_subfolders {
                DEPTH_LIMIT + 1
            } else {
                1
            })
            .filter(|p| roots.contains(p))
            .last();
        if matching_root.is_none() && !roots.contains(path.as_path()) {
            continue;
        }
        if !*checked_parents
            .entry(parent)
            .or_insert_with(|| validate_ancestry(parent).is_ok())
        {
            continue;
        }
        if let Some((meta, storage)) = scan.inspect(&path)
            && meta.is_file()
        {
            scan.add_file(&path, &meta, storage);
            if let Some(root) = matching_root {
                for folder in parent.ancestors().take_while(|p| p.starts_with(root)) {
                    if !scan.folders.contains_key(folder) {
                        scan.folder(folder, win32::storage(folder));
                    }
                }
            }
        }
    }
    for &root in &roots {
        if let Err(reason) = validate_ancestry(root) {
            scan.notice(root, reason);
            continue;
        }
        let Some((meta, storage)) = scan.inspect(root) else {
            continue;
        };
        if meta.is_dir() {
            scan.folder(root, storage);
            selected_dirs.insert(root.to_path_buf());
            current.insert(root.to_path_buf());
        } else if !scan.add_file(root, &meta, storage) {
            if let Some(parent) = root.parent() {
                scan.truncated.insert(parent.into());
            }
            break;
        }
    }
    for depth in 0..=DEPTH_LIMIT {
        if current.is_empty() || !scan.truncated.is_empty() {
            break;
        }
        let mut next = BTreeSet::new();
        for dir in &current {
            if !visited.insert(dir.clone()) {
                continue;
            }
            if let Err(reason) = validate_ancestry(dir) {
                scan.notice(dir, reason);
                continue;
            }
            let Ok(entries) = fs::read_dir(dir) else {
                scan.notice(dir, ScanNoticeReason::Unreadable);
                continue;
            };
            let mut paths = Vec::new();
            for entry in entries {
                match entry {
                    Ok(e) => paths.push(e.path()),
                    Err(_) => scan.notice(dir, ScanNoticeReason::Unreadable),
                }
            }
            paths.sort_unstable();
            for child in paths {
                let Some((meta, storage)) = scan.inspect(&child) else {
                    continue;
                };
                if meta.is_dir() {
                    if include_subfolders {
                        if depth == DEPTH_LIMIT {
                            scan.notice(&child, ScanNoticeReason::Depth)
                        } else {
                            scan.folder(&child, storage);
                            next.insert(child);
                        }
                    }
                } else if !scan.add_file(&child, &meta, storage) {
                    for unscanned in current.range::<PathBuf, _>(dir..).chain(next.iter()) {
                        for ancestor in unscanned.ancestors() {
                            if selected_dirs.contains(ancestor) {
                                scan.truncated.insert(ancestor.into());
                            }
                        }
                    }
                    break;
                }
            }
            if !scan.truncated.is_empty() {
                break;
            }
        }
        current = next;
    }
    Ok(scan.finish(revision))
}

pub fn sample(revision: u32) -> Catalog {
    const NAMES: [&str; 12] = [
        "회이록.pdf",
        "영수증.pdf",
        "영수증 (검토용).pdf",
        "프로젝트 회의록.docx",
        "IMG_4821.JPG",
        "IMG_4822.HEIC",
        "DSC00124.MP4",
        "인터뷰 B.MOV",
        "표지_최종.PSD",
        "표지_진짜최종.PSD",
        "Hero  Banner.PNG",
        "봄 시안_v1.PSD",
    ];
    let parent = "체험 샘플";
    let folder_id = "sample-folder";
    let files = NAMES
        .iter()
        .enumerate()
        .map(|(index, &name)| {
            let image = supported_image(Path::new(name));
            FileItem {
                id: format!("sample-{:02}", index + 1),
                name: name.into(),
                folder_ids: vec![folder_id.into()],
                storage: Storage::Ntfs,
                display_parent: parent.into(),
                size_bytes: (1024 * (index + 1)).to_string(),
                modified_at_ms: Some(1796256000000),
                created_at_ms: Some(1796256000000),
                exif_date: image.then(|| "2026-12-03".into()),
                exif_state: if image {
                    ExifState::Found
                } else {
                    ExifState::Missing
                },
            }
        })
        .collect();
    Catalog {
        info: HashMap::new(),
        files,
        folders: vec![FolderNode {
            id: folder_id.into(),
            parent_id: None,
            display_path: parent.into(),
            storage: Storage::Ntfs,
            file_count: 12,
            truncated: false,
        }],
        result: ScanResult {
            revision,
            count: 12,
            truncated: false,
            roots_truncated: vec![],
            notices: vec![],
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn weak_ids_follow_approved_moves_and_leave_reused_sources_available() {
        let mut old = sample(1);
        old.files.truncate(3);
        for (i, file) in old.files.iter_mut().enumerate() {
            file.storage = Storage::Smb;
            file.name = format!("old{i}");
        }
        let parent = Path::new(&old.files[0].display_parent);
        let moves = [
            (parent.join("old0"), parent.join("old1")),
            (parent.join("old1"), parent.join("old0")),
            (parent.join("old2"), parent.join("new2")),
        ]
        .into();
        let mut current = old.clone();
        let mut unrelated = old.files[2].clone();
        unrelated.id = "unrelated".into();
        current.files[2].name = "new2".into();
        for (i, file) in current.files.iter_mut().enumerate() {
            file.id = format!("scan{i}");
        }
        current.files.push(unrelated);
        current.inherit_weak_ids(&old, &moves);
        assert_eq!(current.files[0].id, old.files[1].id);
        assert_eq!(current.files[1].id, old.files[0].id);
        assert_eq!(current.files[2].id, old.files[2].id);
        assert_eq!(current.files[3].id, "unrelated");
    }

    #[test]
    fn limit_triggers_only_on_an_additional_eligible_file() {
        assert_eq!(FILE_LIMIT, 10_000);
        let temp = tempfile::tempdir().unwrap();
        let roots = [temp.path().into()];
        for name in ["b", "a"] {
            fs::write(temp.path().join(name), []).unwrap();
        }
        let full = scan_limited(&roots, true, 1, 2, &[]).unwrap();
        assert_eq!(full.files.len(), 2);
        assert!(!full.result.truncated);
        fs::write(temp.path().join("c"), []).unwrap();
        let cut = scan_limited(&roots, true, 2, 2, &[]).unwrap();
        assert_eq!(
            cut.files
                .iter()
                .map(|f| f.name.as_str())
                .collect::<Vec<_>>(),
            ["a", "b"]
        );
        assert_eq!(cut.result.roots_truncated, [folder_id(temp.path())]);
        assert!(cut.folders[0].truncated);
        assert!(
            cut.result
                .notices
                .iter()
                .any(|n| n.reason == ScanNoticeReason::Limit)
        );
    }

    #[test]
    fn additions_respect_previous_order_capacity_and_current_authority() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a");
        let z = tmp.path().join("z");
        for dir in [&a, &z] {
            fs::create_dir(dir).unwrap();
        }
        for name in ["1", "2"] {
            fs::write(z.join(name), []).unwrap();
        }
        fs::write(a.join("new"), []).unwrap();
        let first = scan_limited(std::slice::from_ref(&z), true, 1, 2, &[]).unwrap();
        let roots = [a.clone(), z.clone()];
        let merged = scan_limited(&roots, true, 2, 2, &first.files).unwrap();
        assert_eq!(
            merged.files.iter().map(|f| &f.id).collect::<Vec<_>>(),
            first.files.iter().map(|f| &f.id).collect::<Vec<_>>()
        );
        assert!(merged.result.truncated);
        fs::remove_file(z.join("1")).unwrap();
        let with_space = scan_limited(&roots, true, 3, 2, &merged.files).unwrap();
        assert_eq!(
            with_space
                .files
                .iter()
                .map(|f| f.name.as_str())
                .collect::<Vec<_>>(),
            ["2", "new"]
        );
        assert!(!with_space.result.truncated);
        let removed = scan_limited(&[a], true, 4, 2, &with_space.files).unwrap();
        assert_eq!(removed.files.len(), 1);
        assert_eq!(removed.files[0].name, "new");
    }
}
