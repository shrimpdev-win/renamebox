use crate::model::{AppError, EntryReason, ErrorCode, ProgressPhase, Storage};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use uuid::Uuid;

pub(crate) fn key(path: &Path) -> String {
    crate::engine::validator::name_key(&path.to_string_lossy())
}

pub(crate) fn io_error(e: io::Error) -> AppError {
    AppError::simple(ErrorCode::Io)
        .with_os_code(e.raw_os_error())
        .with_param("detail", e.to_string())
}

pub(crate) fn checked_path(parent: &str, leaf: &str) -> Result<PathBuf, AppError> {
    let parent = Path::new(parent);
    let mut parts = Path::new(leaf).components();
    if !parent.is_absolute()
        || !matches!(parts.next(), Some(Component::Normal(_)))
        || parts.next().is_some()
        || leaf.contains(['/', '\\', ':', '\0'])
        || leaf == "."
        || leaf == ".."
    {
        return Err(AppError::simple(ErrorCode::Forbidden));
    }
    Ok(parent.join(leaf))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Stamp {
    pub size: u64,
    pub modified_ns: i64,
    pub file_id: Option<u64>,
    pub storage: Storage,
    directory: (u64, Option<u64>),
}

impl Stamp {
    pub fn read(path: &Path, storage: Storage) -> io::Result<Self> {
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_file() || crate::win32::unsafe_reparse(path, &meta) {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "expected regular file",
            ));
        }
        let time = meta.modified()?;
        let ns = match time.duration_since(UNIX_EPOCH) {
            Ok(duration) => i64::try_from(duration.as_nanos()).unwrap_or(i64::MAX),
            Err(e) => -i64::try_from(e.duration().as_nanos()).unwrap_or(i64::MAX),
        };
        let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let directory = directory_identity(parent, storage)?;
        Ok(Self {
            size: meta.len(),
            modified_ns: ns,
            file_id: if storage == Storage::Ntfs {
                crate::win32::file_id(path)
            } else {
                None
            },
            storage,
            directory,
        })
    }
    pub fn same_directory(&self, other: &Self) -> bool {
        self.directory == other.directory
    }

    fn matches_recorded_file(&self, observed: &Self) -> bool {
        match self.file_id {
            Some(id) => observed.file_id == Some(id),
            None => self.size == observed.size && self.modified_ns == observed.modified_ns,
        }
    }
}

#[cfg(windows)]
fn directory_identity(parent: &Path, storage: Storage) -> io::Result<(u64, Option<u64>)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::*;
    let dir = fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE | FILE_SHARE_WRITE)
        .custom_flags(
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL,
        )
        .open(parent)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(dir.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let id = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    Ok((
        u64::from(info.dwVolumeSerialNumber),
        (storage == Storage::Ntfs).then_some(id),
    ))
}
#[cfg(unix)]
fn directory_identity(parent: &Path, storage: Storage) -> io::Result<(u64, Option<u64>)> {
    use std::os::unix::fs::MetadataExt;
    let meta = fs::symlink_metadata(parent)?;
    Ok((meta.dev(), (storage == Storage::Ntfs).then_some(meta.ino())))
}
#[cfg(not(any(unix, windows)))]
fn directory_identity(_: &Path, _: Storage) -> io::Result<(u64, Option<u64>)> {
    Err(io::ErrorKind::Unsupported.into())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Route {
    pub id: String,
    pub source: PathBuf,
    pub target: PathBuf,
    pub temp: Option<PathBuf>,
    pub stamp: Stamp,
}

pub(crate) struct DirectoryNames(HashMap<PathBuf, HashMap<String, Vec<PathBuf>>>);

impl DirectoryNames {
    pub fn new() -> Self {
        Self(HashMap::new())
    }
    pub fn matching(&mut self, path: &Path) -> io::Result<&[PathBuf]> {
        let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        if !self.0.contains_key(parent) {
            let mut names: HashMap<String, Vec<PathBuf>> = HashMap::new();
            for entry in fs::read_dir(parent)? {
                let entry = entry?.path();
                names.entry(key(&entry)).or_default().push(entry);
            }
            self.0.insert(parent.to_owned(), names);
        }
        Ok(self.0[parent].get(&key(path)).map_or(&[], Vec::as_slice))
    }
}

pub(crate) fn prepare(routes: &mut [Route]) -> Result<(), AppError> {
    let mut sources = HashMap::new();
    let mut targets = HashSet::new();
    let mut names = DirectoryNames::new();
    for (idx, r) in routes.iter().enumerate() {
        let src = key(&r.source);
        if sources.insert(src, idx).is_some() || !targets.insert(key(&r.target)) {
            return Err(AppError::simple(ErrorCode::Conflict));
        }
        if names.matching(&r.source).map_err(io_error)? != [r.source.clone()] {
            return Err(AppError::simple(ErrorCode::StalePlan));
        }
    }
    let mut coupled = HashSet::new();
    for (i, r) in routes.iter().enumerate() {
        let dest = key(&r.target);
        let occupied = names.matching(&r.target).map_err(io_error)?;
        if let Some(&j) = sources.get(&dest) {
            coupled.insert(i);
            coupled.insert(j);
        } else if !occupied.is_empty() || fs::symlink_metadata(&r.target).is_ok() {
            return Err(
                AppError::simple(ErrorCode::Conflict).with_param("reason", "targetOccupied")
            );
        }
    }
    for i in coupled {
        let temp = routes[i]
            .source
            .with_file_name(format!(".__br_tmp_{}", Uuid::new_v4()));
        routes[i].temp = Some(temp);
    }
    Ok(())
}

#[cfg(windows)]
fn no_replace(source: &Path, target: &Path, stamp: &Stamp) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::*;
    let parent = source.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let _dir = fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL,
        )
        .open(parent)?;
    for ancestor in parent.ancestors() {
        let meta = fs::symlink_metadata(ancestor)?;
        if crate::win32::unsafe_reparse(ancestor, &meta) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
    }
    // Pin the source against replacement while comparing attributes and moving it.
    let handle = fs::OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL)
        .open(source)?;
    if stamp.storage == Storage::Ntfs {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if info.nNumberOfLinks > 1 {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "ambiguous hard-linked source",
            ));
        }
    }
    if &Stamp::read(source, stamp.storage)? != stamp {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "source changed"));
    }
    let dest =
        fs::canonicalize(parent)?.join(target.file_name().ok_or(io::ErrorKind::InvalidInput)?);
    let wide: Vec<u16> = dest.as_os_str().encode_wide().collect();
    let n = std::mem::size_of::<FILE_RENAME_INFO>() + wide.len() * 2;
    let mut buf = vec![0usize; n.div_ceil(std::mem::size_of::<usize>())];
    let info = buf.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // The usize allocation provides the alignment of FILE_RENAME_INFO. Its zeroed
    // union requests ReplaceIfExists=FALSE and a null RootDirectory.
    unsafe {
        (*info).FileNameLength = (wide.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(
            wide.as_ptr(),
            std::ptr::addr_of_mut!((*info).FileName).cast(),
            wide.len(),
        );
        if SetFileInformationByHandle(
            handle.as_raw_handle(),
            FileRenameInfo,
            info.cast(),
            n as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn no_replace(source: &Path, target: &Path, stamp: &Stamp) -> io::Result<()> {
    use std::ffi::{CString, c_char, c_int, c_uint};
    use std::os::unix::ffi::OsStrExt;
    unsafe extern "C" {
        fn renameat2(
            oldfd: c_int,
            old: *const c_char,
            newfd: c_int,
            new: *const c_char,
            flags: c_uint,
        ) -> c_int;
    }
    if &Stamp::read(source, stamp.storage)? != stamp {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let a = CString::new(source.as_os_str().as_bytes())?;
    let b = CString::new(target.as_os_str().as_bytes())?;
    if unsafe { renameat2(-100, a.as_ptr(), -100, b.as_ptr(), 1) } != 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn no_replace(_: &Path, _: &Path, _: &Stamp) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum Place {
    Source,
    Temp,
    Target,
}
impl Route {
    fn path(&self, place: Place) -> &Path {
        match place {
            Place::Source => &self.source,
            Place::Target => &self.target,
            Place::Temp => self.temp.as_ref().expect("staged route"),
        }
    }
}

// Valid plans have unique source and target keys, so every vertex has at
// most one predecessor and one successor. Components are paths or cycles.
fn components(routes: &[Route]) -> Vec<Vec<usize>> {
    let owners: HashMap<_, _> = routes
        .iter()
        .enumerate()
        .map(|(i, r)| (key(&r.source), i))
        .collect();
    let mut links = vec![[None; 2]; routes.len()];
    for (i, r) in routes.iter().enumerate() {
        if let Some(&j) = owners.get(&key(&r.target)) {
            links[i][0] = Some(j);
            links[j][1] = Some(i);
        }
    }
    let mut group_of = vec![usize::MAX; routes.len()];
    let mut groups = Vec::new();
    let mut stack = Vec::new();
    for start in 0..routes.len() {
        if group_of[start] != usize::MAX {
            continue;
        }
        let group = groups.len();
        groups.push(Vec::new());
        group_of[start] = group;
        stack.push(start);
        while let Some(i) = stack.pop() {
            for j in links[i].into_iter().flatten() {
                if group_of[j] == usize::MAX {
                    group_of[j] = group;
                    stack.push(j);
                }
            }
        }
    }
    // Preserve selection order within each group as well as between groups.
    for (i, group) in group_of.into_iter().enumerate() {
        groups[group].push(i);
    }
    groups
}

pub(crate) fn reason(e: &io::Error) -> EntryReason {
    #[cfg(windows)]
    if matches!(e.raw_os_error(), Some(32 | 33)) {
        return EntryReason::Locked;
    }
    match e.kind() {
        io::ErrorKind::AlreadyExists => EntryReason::TargetOccupied,
        io::ErrorKind::NotFound => EntryReason::SourceMissing,
        io::ErrorKind::PermissionDenied => EntryReason::AccessDenied,
        io::ErrorKind::Unsupported | io::ErrorKind::InvalidInput => EntryReason::UnsupportedEntry,
        io::ErrorKind::InvalidData => EntryReason::SourceChanged,
        _ => EntryReason::Io,
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum Position {
    Settled(Place),
    Attempt { from: Place, to: Place },
}

pub(crate) type Checkpoint<'a> = dyn FnMut(&str, Position) -> Result<(), AppError> + 'a;

fn recorded_move(
    row: &Route,
    from: Place,
    to: Place,
    stamp: &Stamp,
    checkpoint: &mut Checkpoint<'_>,
) -> Result<Result<(), EntryReason>, AppError> {
    checkpoint(&row.id, Position::Attempt { from, to })?;
    match no_replace(row.path(from), row.path(to), stamp) {
        Ok(()) => {
            checkpoint(&row.id, Position::Settled(to))?;
            Ok(Ok(()))
        }
        Err(e) => {
            let failure = reason(&e);
            if failure != EntryReason::Io {
                checkpoint(&row.id, Position::Settled(from))?;
            }
            Ok(Err(failure))
        }
    }
}

pub(crate) fn forward(
    routes: &[Route],
    checkpoint: &mut Checkpoint<'_>,
    progress: &mut dyn FnMut(ProgressPhase, u32),
) -> Result<Option<(String, EntryReason)>, AppError> {
    let mut done = 0;
    for group in components(routes) {
        for &i in &group {
            let row = &routes[i];
            if row.temp.is_some() {
                if let Err(why) =
                    recorded_move(row, Place::Source, Place::Temp, &row.stamp, checkpoint)?
                {
                    return Ok(Some((row.id.clone(), why)));
                }
                progress(ProgressPhase::Staging, done);
            }
        }
        for i in group {
            let row = &routes[i];
            let from = if row.temp.is_some() {
                Place::Temp
            } else {
                Place::Source
            };
            if let Err(why) = recorded_move(row, from, Place::Target, &row.stamp, checkpoint)? {
                return Ok(Some((row.id.clone(), why)));
            }
            done += 1;
            progress(ProgressPhase::Publishing, done);
        }
    }
    Ok(None)
}

#[derive(Default)]
pub(crate) struct Restoration {
    pub held: HashMap<String, EntryReason>,
    pub modified: HashSet<String>,
    pub touched: HashSet<String>,
}

enum LocationEvidence {
    Identified(Place, Stamp),
    Unmatched {
        candidates: Vec<(Place, Stamp)>,
        other_spellings: Vec<PathBuf>,
    },
}

fn locate(row: &Route, names: &mut DirectoryNames) -> Result<LocationEvidence, EntryReason> {
    let mut candidates = Vec::new();
    let mut other_spellings = Vec::new();
    for place in [Place::Source, Place::Temp, Place::Target] {
        if place == Place::Temp && row.temp.is_none() {
            continue;
        }
        let path = row.path(place);
        let entries = names.matching(path).map_err(|e| reason(&e))?;
        if entries.len() > 1 {
            return Err(EntryReason::DuplicateTarget);
        }
        let Some(entry) = entries.first() else {
            continue;
        };
        let exact = entry.as_os_str() == path.as_os_str();
        // A case-only rename exposes the same entry at two planned paths. Read
        // it once under its actual, planned spelling.
        if !exact
            && [Some(&row.source), row.temp.as_ref(), Some(&row.target)]
                .into_iter()
                .flatten()
                .any(|p| p.as_os_str() == entry.as_os_str())
        {
            continue;
        }
        // An occupied but unreadable path cannot be ruled out as the original.
        let stamp = Stamp::read(entry, row.stamp.storage).map_err(|err| reason(&err))?;
        if !stamp.same_directory(&row.stamp) {
            return Err(EntryReason::SourceChanged);
        }
        if row.stamp.file_id.is_some() && stamp.file_id.is_none() {
            return Err(EntryReason::Io);
        }
        if exact {
            candidates.push((place, stamp));
        } else if row.stamp.matches_recorded_file(&stamp) {
            // An external rename produced a spelling outside the authorized route.
            return Err(EntryReason::SourceChanged);
        } else {
            other_spellings.push(entry.clone());
        }
    }
    if candidates.is_empty() {
        return Err(if other_spellings.is_empty() {
            EntryReason::SourceMissing
        } else {
            EntryReason::SourceChanged
        });
    }
    // The filesystem rename can survive even when its checkpoint does not.
    let mut matches = candidates
        .iter()
        .filter(|(_, stamp)| row.stamp.matches_recorded_file(stamp));
    match (matches.next(), matches.next()) {
        (Some((place, stamp)), None) => Ok(LocationEvidence::Identified(*place, stamp.clone())),
        (None, _) => Ok(LocationEvidence::Unmatched {
            candidates,
            other_spellings,
        }),
        _ => Err(EntryReason::SourceChanged),
    }
}

// An editor may have replaced the document. A checkpoint can authorize its
// surviving pathname only after accounting for the other files in the batch.
fn locate_replacement(
    mut candidates: Vec<(Place, Stamp)>,
    checkpoint: Option<Position>,
    legacy: bool,
) -> Result<(Place, Stamp), EntryReason> {
    if candidates.len() > 1 {
        if let Some(Position::Settled(expected)) = checkpoint
            && expected != Place::Source
            && candidates.iter().any(|(p, _)| *p == expected)
            && candidates.iter().any(|(p, _)| *p == Place::Source)
        {
            return Err(EntryReason::TargetOccupied);
        }
        return Err(EntryReason::SourceChanged);
    }
    let (place, stamp) = candidates.pop().ok_or(EntryReason::SourceMissing)?;
    let authorized = match checkpoint {
        Some(Position::Settled(expected)) => place == expected,
        Some(Position::Attempt { from, to }) => place == from || place == to,
        None => legacy,
    };
    if authorized {
        Ok((place, stamp))
    } else if place == Place::Source && checkpoint.is_none() {
        Err(EntryReason::SourceChanged)
    } else {
        Err(EntryReason::SourceMissing)
    }
}

pub(crate) fn restore(
    routes: &[Route],
    positions: &HashMap<String, Position>,
    legacy: bool,
    checkpoint: &mut Checkpoint<'_>,
    progress: &mut dyn FnMut(ProgressPhase, u32),
) -> Result<Restoration, AppError> {
    let mut result = Restoration::default();
    let mut names = DirectoryNames::new();
    let observed: Vec<_> = routes.iter().map(|row| locate(row, &mut names)).collect();
    let identified_paths: HashSet<_> = routes
        .iter()
        .zip(&observed)
        .filter_map(|(row, evidence)| match evidence {
            Ok(LocationEvidence::Identified(place, _)) => Some(row.path(*place)),
            _ => None,
        })
        .collect();
    let mut located: Vec<_> = routes
        .iter()
        .zip(observed)
        .map(|(row, evidence)| match evidence? {
            LocationEvidence::Identified(place, stamp) => Ok((place, stamp)),
            LocationEvidence::Unmatched {
                mut candidates,
                other_spellings,
            } => {
                if other_spellings
                    .iter()
                    .any(|p| !identified_paths.contains(p.as_path()))
                {
                    return Err(EntryReason::SourceChanged);
                }
                candidates.retain(|(place, _)| !identified_paths.contains(row.path(*place)));
                locate_replacement(candidates, positions.get(&row.id).copied(), legacy)
            }
        })
        .collect();

    // Two logical rows must never claim one physical entry, including when
    // an editor replaced a file inside a partially published swap.
    let mut counts = HashMap::new();
    for (row, found) in routes.iter().zip(&located) {
        if let Ok((place, _)) = found {
            *counts.entry(row.path(*place).to_owned()).or_insert(0usize) += 1;
        }
    }
    for (row, found) in routes.iter().zip(&mut located) {
        if let Ok((place, stamp)) = found {
            if counts[row.path(*place)] != 1 {
                *found = Err(EntryReason::SourceChanged);
                continue;
            }
            if *place != Place::Source || positions.contains_key(&row.id) {
                result.touched.insert(row.id.clone());
            }
            if *stamp != row.stamp {
                result.modified.insert(row.id.clone());
            }
        }
    }

    let mut restored = 0;
    for group in components(routes).into_iter().rev() {
        // Validate all return addresses before staging a published swap.
        // A held component stays at its observed names for manual inspection.
        for &i in &group {
            if let Ok((place, _)) = &located[i]
                && *place != Place::Source
            {
                let why = match names.matching(&routes[i].source) {
                    Ok(paths) if paths.iter().any(|p| counts.get(p) != Some(&1)) => {
                        Some(EntryReason::TargetOccupied)
                    }
                    Err(e) => Some(reason(&e)),
                    _ => None,
                };
                if let Some(why) = why {
                    located[i] = Err(why);
                }
            }
        }
        if group.iter().any(|i| located[*i].is_err()) {
            for &i in &group {
                match &located[i] {
                    Ok((Place::Source, _)) => {
                        restored += 1;
                    }
                    Ok(_) => {
                        result
                            .held
                            .insert(routes[i].id.clone(), EntryReason::Dependency);
                    }
                    Err(why) => {
                        result.held.insert(routes[i].id.clone(), *why);
                    }
                }
                progress(ProgressPhase::RollingBack, restored);
            }
            continue;
        }
        for &i in group.iter().rev() {
            let row = &routes[i];
            if let Ok((Place::Target, stamp)) = &located[i]
                && row.temp.is_some()
            {
                match recorded_move(row, Place::Target, Place::Temp, stamp, checkpoint)? {
                    Ok(()) => {
                        located[i] = Ok((Place::Temp, stamp.clone()));
                    }
                    Err(why) => located[i] = Err(why),
                }
            }
        }
        for i in group.into_iter().rev() {
            let row = &routes[i];
            let restored_row = match &located[i] {
                Ok((Place::Source, _)) => Ok(()),
                Ok((place, stamp)) => recorded_move(row, *place, Place::Source, stamp, checkpoint)?,
                Err(e) => Err(*e),
            };
            match restored_row {
                Ok(()) => {
                    restored += 1;
                }
                Err(why) => {
                    result.held.insert(row.id.clone(), why);
                }
            }
            progress(ProgressPhase::RollingBack, restored);
        }
    }
    Ok(result)
}
