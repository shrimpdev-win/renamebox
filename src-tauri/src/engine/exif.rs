use crate::model::{ExifState, FileItem, Storage};
use crate::{storage::scanner::validate_ancestry, win32};
use chrono::NaiveDate;
use exif::{In, Tag, Value};
use std::collections::HashMap;
use std::fs::{File, Metadata};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

const READ_LIMIT: usize = 8 * 1024 * 1024;
const CACHE_LIMIT: usize = 10_000;

// The HEIF parser seeks directly to Exif item extents. Count bytes actually
// read, not offsets, so metadata after a large image payload remains accessible.
struct BudgetReader {
    file: File,
    remaining: usize,
}

impl Read for BudgetReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.remaining == 0 && !buf.is_empty() {
            return Err(io::Error::other("EXIF metadata exceeds the read budget"));
        }
        let max = buf.len().min(self.remaining);
        let n = self.file.read(&mut buf[..max])?;
        self.remaining -= n;
        Ok(n)
    }
}

impl Seek for BudgetReader {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.file.seek(pos)
    }
}

#[derive(Hash, PartialEq, Eq)]
struct CacheKey {
    path: PathBuf,
    id: Option<u64>,
    size: u64,
    modified: SystemTime,
}

type Reading = (ExifState, Option<String>);
static CACHE: LazyLock<Mutex<HashMap<CacheKey, Reading>>> = LazyLock::new(Mutex::default);

fn open_local(path: &Path) -> io::Result<File> {
    let mut opts = File::options();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::*;
        opts.custom_flags(FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
    }
    let file = opts.open(path)?;
    if win32::online_only(&file.metadata()?) {
        return Err(io::Error::other("Online-only file"));
    }
    Ok(file)
}

fn read_date(path: &Path) -> Reading {
    let Ok(file) = open_local(path) else {
        return (ExifState::Unreadable, None);
    };
    let mut stream = BufReader::new(BudgetReader {
        file,
        remaining: READ_LIMIT,
    });
    // kamadak-exif locates APP1 in JPEG and resolves iinf/iloc Exif items in HEIC.
    let data = match exif::Reader::new().read_from_container(&mut stream) {
        Ok(exif) => exif,
        Err(exif::Error::NotFound(_)) => return (ExifState::Missing, None),
        Err(_) => return (ExifState::Unreadable, None),
    };
    let Some(field) = data.get_field(Tag::DateTimeOriginal, In::PRIMARY) else {
        return (ExifState::Missing, None);
    };
    let Value::Ascii(values) = &field.value else {
        return (ExifState::Unreadable, None);
    };
    let date = values
        .first()
        .and_then(|v| v.get(..10))
        .and_then(|v| std::str::from_utf8(v).ok())
        .and_then(|s| NaiveDate::parse_from_str(s, "%Y:%m:%d").ok())
        .map(|d| d.to_string());
    if date.is_some() {
        (ExifState::Found, date)
    } else {
        (ExifState::Unreadable, None)
    }
}

fn lookup(path: &Path, metadata: &Metadata, storage: Storage) -> Reading {
    if win32::online_only(metadata) {
        return (ExifState::Unreadable, None);
    }
    let Ok(modified) = metadata.modified() else {
        return read_date(path);
    };
    let key = CacheKey {
        path: path.into(),
        id: if storage == Storage::Ntfs {
            win32::file_id(path)
        } else {
            None
        },
        size: metadata.len(),
        modified,
    };
    if let Ok(cache) = CACHE.lock()
        && let Some(value) = cache.get(&key)
    {
        return value.clone();
    }
    let result = read_date(path);
    if result.0 != ExifState::Unreadable
        && let Ok(mut cache) = CACHE.lock()
    {
        if cache.len() >= CACHE_LIMIT {
            cache.clear()
        }
        cache.insert(key, result.clone());
    }
    result
}

pub fn enrich(item: &mut FileItem) {
    if item.exif_state != ExifState::Pending {
        return;
    }
    let path = Path::new(&item.display_parent).join(&item.name);
    let result = if validate_ancestry(&path).is_err() {
        (ExifState::Unreadable, None)
    } else if let Ok(metadata) = path.symlink_metadata() {
        lookup(&path, &metadata, item.storage)
    } else {
        (ExifState::Unreadable, None)
    };
    (item.exif_state, item.exif_date) = result;
}
