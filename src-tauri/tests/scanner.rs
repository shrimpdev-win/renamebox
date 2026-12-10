use rename_box_lib::{
    engine::exif::enrich,
    model::{ExifState, ScanNoticeReason},
    storage::scanner::{folder_id, sample, scan},
    win32,
};
use std::fs;
use tempfile::tempdir;

#[test]
fn recursive_scan_preserves_memberships_and_stable_ids() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().to_owned();
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    let child = sub.join("nested.jpg");
    fs::write(&child, []).unwrap();
    fs::write(root.join("root.txt"), []).unwrap();
    fs::write(root.join(".__br_tmp_private"), []).unwrap();
    let nonrecursive = scan(std::slice::from_ref(&root), false, 1).unwrap();
    assert_eq!(nonrecursive.result.count, 1);
    let listing = scan(&[child.clone(), sub.clone(), root.clone()], true, 3).unwrap();
    assert_eq!(listing.files.len(), 2);
    assert_eq!(listing.result.revision, 3);
    let nested = listing
        .files
        .iter()
        .find(|file| file.name == "nested.jpg")
        .unwrap();
    assert_eq!(nested.folder_ids, [folder_id(&sub), folder_id(&root)]);
    assert_eq!(nested.exif_state, ExifState::Pending);
    let again = scan(std::slice::from_ref(&root), true, 4).unwrap();
    assert_eq!(
        again
            .files
            .iter()
            .find(|f| f.name == "nested.jpg")
            .unwrap()
            .id,
        nested.id
    );
    assert_eq!(
        again
            .folders
            .iter()
            .find(|f| f.id == folder_id(&root))
            .unwrap()
            .file_count,
        2
    );
    assert_eq!(
        listing
            .folders
            .iter()
            .find(|f| f.id == folder_id(&sub))
            .unwrap()
            .parent_id,
        Some(folder_id(&root))
    );
    let direct = scan(&[child], false, 5).unwrap();
    assert_eq!(direct.result.count, 1);
}

#[test]
fn folder_depth_and_unsupported_roots_are_visible() {
    let tmp = tempdir().unwrap();
    let mut path = tmp.path().to_owned();
    for _ in 0..34 {
        path.push("d");
        fs::create_dir(&path).unwrap();
    }
    fs::write(path.join("deep.txt"), []).unwrap();
    let result = scan(&[tmp.path().into(), "relative.txt".into()], true, 1).unwrap();
    assert!(result.files.is_empty());
    assert!(
        result
            .result
            .notices
            .iter()
            .any(|n| n.reason == ScanNoticeReason::Depth)
    );
    assert!(
        result
            .result
            .notices
            .iter()
            .any(|n| n.reason == ScanNoticeReason::Unsupported)
    );
}

#[test]
fn virtual_files_never_refer_to_absolute_disk_paths() {
    let catalog = sample(17);
    assert_eq!(catalog.result.count, 12);
    assert_eq!(catalog.result.revision, 17);
    assert!(
        catalog
            .files
            .iter()
            .all(|f| !std::path::Path::new(&f.display_parent).is_absolute())
    );
    assert_eq!(
        catalog
            .files
            .iter()
            .filter(|f| f.exif_state == ExifState::Found)
            .count(),
        2
    );
    assert!(!win32::get_system_locale().is_empty());
}

// A TIFF IFD0 pointing to an Exif IFD with one DateTimeOriginal ASCII entry.
fn tiff() -> Vec<u8> {
    let mut data = b"II\x2a\0\x08\0\0\0".to_vec();
    data.extend_from_slice(&[1, 0, 0x69, 0x87, 4, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0]);
    data.extend_from_slice(&[1, 0, 0x03, 0x90, 2, 0, 20, 0, 0, 0, 44, 0, 0, 0, 0, 0, 0, 0]);
    data.extend_from_slice(b"2026:12:03 10:11:12\0");
    data
}

fn jpeg() -> Vec<u8> {
    let tiff = tiff();
    let mut data = vec![0xff, 0xd8, 0xff, 0xe1];
    data.extend_from_slice(&(tiff.len() as u16 + 8).to_be_bytes());
    data.extend_from_slice(b"Exif\0\0");
    data.extend(tiff);
    data.extend([0xff, 0xd9]);
    data
}

fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut data = (body.len() as u32 + 8).to_be_bytes().to_vec();
    data.extend(kind);
    data.extend(body);
    data
}

fn heic() -> Vec<u8> {
    let mut data = boxed(b"ftyp", b"heic\0\0\0\0mif1heic");
    let mut item = vec![0, 0, 0, 0];
    item.extend(tiff());
    let mut info = vec![0, 0, 0, 0, 0, 1];
    info.extend(boxed(b"infe", b"\x02\0\0\0\0\x01\0\0Exif\0"));
    // iloc v1, item 1 lives in the idat box, with a single four-byte length.
    let mut location = vec![1, 0, 0, 0, 0x04, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 1];
    location.extend((item.len() as u32).to_be_bytes());
    let mut meta = vec![0, 0, 0, 0];
    meta.extend(boxed(b"iinf", &info));
    meta.extend(boxed(b"iloc", &location));
    meta.extend(boxed(b"idat", &item));
    data.extend(boxed(b"meta", &meta));
    data
}

#[test]
fn jpeg_and_heic_read_only_on_demand_and_report_missing_data() {
    let tmp = tempdir().unwrap();
    fs::write(tmp.path().join("photo.jpg"), jpeg()).unwrap();
    fs::write(tmp.path().join("phone.heic"), heic()).unwrap();
    fs::write(tmp.path().join("empty.jpg"), [0xff, 0xd8, 0xff, 0xd9]).unwrap();
    let listing = scan(&[tmp.path().into()], false, 1).unwrap();
    for mut file in listing.files {
        assert_eq!(file.exif_state, ExifState::Pending);
        enrich(&mut file);
        if file.name == "empty.jpg" {
            assert_eq!(file.exif_state, ExifState::Missing);
            assert!(file.exif_date.is_none());
        } else {
            assert_eq!(file.exif_state, ExifState::Found, "{}", file.name);
            assert_eq!(file.exif_date.as_deref(), Some("2026-12-03"));
        }
    }
}

#[test]
fn separate_files_have_distinct_file_ids() {
    let tmp = tempdir().unwrap();
    let a = tmp.path().join("a");
    let b = tmp.path().join("b");
    fs::write(&a, [1]).unwrap();
    fs::write(&b, [2]).unwrap();
    assert_ne!(win32::file_id(&a).unwrap(), win32::file_id(&b).unwrap());
}

#[cfg(windows)]
#[test]
fn rename_access_detects_sharing_conflicts_without_modifying_files() {
    use rename_box_lib::model::ConflictKind;
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("locked");
    assert_eq!(
        win32::rename_access(&path),
        Err(ConflictKind::SourceMissing)
    );
    fs::write(&path, b"original bytes").unwrap();
    let held = fs::File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)
        .unwrap();
    assert_eq!(win32::rename_access(&path), Err(ConflictKind::Locked));
    drop(held);
    assert_eq!(win32::rename_access(&path), Ok(()));
    assert_eq!(fs::read(path).unwrap(), b"original bytes");
}

#[cfg(windows)]
#[test]
fn offline_jpeg_never_opens_a_valid_exif_payload() {
    use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
    use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_OFFLINE, SetFileAttributesW};
    let temp = tempdir().unwrap();
    let path = temp.path().join("online.jpg");
    fs::write(&path, jpeg()).unwrap();
    let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let old = path.metadata().unwrap().file_attributes();
    // Mark a real NTFS file offline without requiring a OneDrive account.
    assert_ne!(
        unsafe { SetFileAttributesW(wide.as_ptr(), old | FILE_ATTRIBUTE_OFFLINE) },
        0
    );
    let mut listing = scan(&[temp.path().into()], false, 1).unwrap();
    let mut file = listing.files.pop().unwrap();
    let scanned_state = file.exif_state;
    file.exif_state = ExifState::Pending;
    enrich(&mut file);
    assert_ne!(unsafe { SetFileAttributesW(wide.as_ptr(), old) }, 0);
    assert_eq!(scanned_state, ExifState::Unreadable);
    assert_eq!(file.exif_state, ExifState::Unreadable);
    assert!(file.exif_date.is_none());
}
