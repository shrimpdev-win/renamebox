use crate::model::{ConflictKind, Storage};
use std::fs::Metadata;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct FileInfo {
    pub volume: u64,
    pub index: u64,
    pub links: u64,
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::fs::{File, OpenOptions};
    use std::io;
    use std::os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    };
    use std::ptr::null_mut;
    use windows_sys::Win32::{Globalization::*, Storage::FileSystem::*};

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn attributes_handle(path: &Path) -> io::Result<File> {
        OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(
                FILE_FLAG_OPEN_REPARSE_POINT
                    | FILE_FLAG_OPEN_NO_RECALL
                    | FILE_FLAG_BACKUP_SEMANTICS,
            )
            .open(path)
    }

    pub(crate) fn file_info(path: &Path) -> Option<FileInfo> {
        let file = attributes_handle(path).ok()?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // The file owns the handle throughout the call and info is writable.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return None;
        }
        Some(FileInfo {
            volume: u64::from(info.dwVolumeSerialNumber),
            index: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
            links: u64::from(info.nNumberOfLinks),
        })
    }

    pub fn rename_access(path: &Path) -> Result<(), ConflictKind> {
        OpenOptions::new()
            .access_mode(DELETE | FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL)
            .open(path)
            .map(drop)
            .map_err(|err| match err.raw_os_error() {
                Some(2 | 3) => ConflictKind::SourceMissing,
                Some(5 | 19) => ConflictKind::AccessDenied,
                Some(32 | 33 | 303) => ConflictKind::Locked,
                _ => ConflictKind::Io,
            })
    }

    pub fn online_only(metadata: &Metadata) -> bool {
        metadata.file_attributes()
            & (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
                | FILE_ATTRIBUTE_RECALL_ON_OPEN
                | FILE_ATTRIBUTE_OFFLINE)
            != 0
    }

    pub fn cloud_tag(path: &Path, metadata: &Metadata) -> bool {
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
            return false;
        }
        let Ok(file) = attributes_handle(path) else {
            return false;
        };
        let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
        // The requested information class corresponds exactly to FILE_ATTRIBUTE_TAG_INFO.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileAttributeTagInfo,
                (&mut tag as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
                size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
            )
        };
        // IO_REPARSE_TAG_CLOUD and its fifteen granular variants differ only in bits 12..15.
        ok != 0 && (tag.ReparseTag & !0xf000) == 0x9000_001a
    }

    pub fn unsafe_reparse(path: &Path, metadata: &Metadata) -> bool {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 && !cloud_tag(path, metadata)
    }

    pub fn volume_storage(path: &Path) -> Option<Storage> {
        let wide_path = wide(path);
        let mut root = vec![0u16; 32768];
        // Buffers stay alive and have the lengths passed to Win32.
        if unsafe { GetVolumePathNameW(wide_path.as_ptr(), root.as_mut_ptr(), root.len() as u32) }
            == 0
        {
            return None;
        }
        if unsafe { GetDriveTypeW(root.as_ptr()) } == 4 {
            return Some(Storage::Smb);
        }
        let mut name = [0u16; 128];
        let ok = unsafe {
            GetVolumeInformationW(
                root.as_ptr(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                null_mut(),
                name.as_mut_ptr(),
                name.len() as u32,
            )
        };
        if ok == 0 {
            return None;
        }
        let end = name.iter().position(|&c| c == 0)?;
        match String::from_utf16_lossy(&name[..end])
            .to_ascii_uppercase()
            .as_str()
        {
            "NTFS" => Some(Storage::Ntfs),
            "EXFAT" => Some(Storage::Exfat),
            "FAT" | "FAT32" => Some(Storage::Fat32),
            _ => None,
        }
    }

    pub fn known_cloud_root(path: &Path) -> bool {
        ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]
            .iter()
            .filter_map(std::env::var_os)
            .filter(|root| !root.is_empty())
            .any(|root| path.starts_with(root))
    }

    pub fn get_system_locale() -> String {
        let mut buf = [0u16; 85];
        // The language ID uses the default sort order when converted to an LCID.
        let n = unsafe {
            LCIDToLocaleName(
                u32::from(GetUserDefaultUILanguage()),
                buf.as_mut_ptr(),
                buf.len() as i32,
                0,
            )
        };
        if n > 1 {
            String::from_utf16_lossy(&buf[..n as usize - 1])
        } else {
            "en".into()
        }
    }
}

#[cfg(windows)]
pub(crate) use native::{
    cloud_tag, file_info, known_cloud_root, online_only, unsafe_reparse, volume_storage,
};
#[cfg(windows)]
pub use native::{get_system_locale, rename_access};

#[cfg(not(windows))]
pub(crate) fn cloud_tag(_: &Path, _: &Metadata) -> bool {
    false
}
#[cfg(not(windows))]
pub(crate) fn known_cloud_root(_: &Path) -> bool {
    false
}
#[cfg(not(windows))]
pub(crate) fn online_only(_: &Metadata) -> bool {
    false
}
#[cfg(not(windows))]
pub(crate) fn unsafe_reparse(_: &Path, metadata: &Metadata) -> bool {
    metadata.file_type().is_symlink()
}
#[cfg(not(windows))]
pub(crate) fn volume_storage(_: &Path) -> Option<Storage> {
    Some(Storage::Ntfs)
}
#[cfg(not(windows))]
pub fn rename_access(path: &Path) -> Result<(), ConflictKind> {
    path.symlink_metadata()
        .map(drop)
        .map_err(|err| match err.kind() {
            std::io::ErrorKind::NotFound => ConflictKind::SourceMissing,
            std::io::ErrorKind::PermissionDenied => ConflictKind::AccessDenied,
            _ => ConflictKind::Io,
        })
}
#[cfg(unix)]
pub(crate) fn file_info(path: &Path) -> Option<FileInfo> {
    use std::os::unix::fs::MetadataExt;
    path.symlink_metadata().ok().map(|metadata| FileInfo {
        volume: metadata.dev(),
        index: metadata.ino(),
        links: metadata.nlink(),
    })
}
#[cfg(not(any(windows, unix)))]
pub(crate) fn file_info(_: &Path) -> Option<FileInfo> {
    None
}

pub fn file_id(path: &Path) -> Option<u64> {
    file_info(path).map(|info| info.index)
}
#[cfg(not(windows))]
pub fn get_system_locale() -> String {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .filter_map(|k| std::env::var(k).ok())
        .find(|v| !v.is_empty())
        .and_then(|v| v.split('.').next().map(|tag| tag.replace('_', "-")))
        .filter(|v| v != "C" && v != "POSIX")
        .unwrap_or_else(|| "en".into())
}

pub fn storage(path: &Path) -> Storage {
    if known_cloud_root(path) || path.symlink_metadata().is_ok_and(|m| cloud_tag(path, &m)) {
        Storage::OneDrive
    } else {
        // Callers without a recognized volume must use weak path-based identity.
        volume_storage(path).unwrap_or(Storage::Smb)
    }
}
