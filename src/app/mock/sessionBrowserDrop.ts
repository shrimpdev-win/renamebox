import type { FileItem, Id, ScanNotice } from '../../lib/types';
import { normalized } from './sessionJournal';

export interface DropContents {
  files: FileItem[];
  roots: Id[];
  individual: Id[];
  notices: ScanNotice[];
}

// Browser paths are relative and virtual. Only name, size and date metadata enter the mock.
export async function readDrop(transfer: DataTransfer): Promise<DropContents> {
  const contents: DropContents = { files: [], roots: [], individual: [], notices: [] };
  const roots = new Set<Id>();
  const seen = new Set<Id>();
  const prefix = 'Browser';
  const folderId = (parts: string[]) => 'drop-folder:' + normalized(parts.join('/'));
  function add(file: File, folders: string[]) {
    const id = 'drop-file:' + [...folders, file.name].join('/');
    if (seen.has(id) || contents.files.length >= 10_001) return;
    seen.add(id);
    const folderIds = folders.length
      ? folders.map((_, i) => folderId(folders.slice(0, i + 1)))
      : [folderId([])];
    contents.files.push({
      id,
      name: file.name,
      folderIds,
      displayParent: [prefix, ...folders].join('\\'),
      sizeBytes: String(file.size),
      modifiedAtMs: file.lastModified,
      createdAtMs: null,
      storage: 'ntfs',
      exifDate: null,
      exifState: 'missing',
    });
    if (folders.length) roots.add(folderIds[0]);
    else contents.individual.push(id);
  }

  // Capture handles within the drop event while the browser grants access to the data store.
  const fallback = Array.from(transfer.files ?? []);
  const entries = Array.from(transfer.items ?? [])
    .map((item) => item.webkitGetAsEntry?.())
    .filter((e) => !!e);
  if (!entries.length) {
    for (const file of fallback) add(file, (file.webkitRelativePath || '').split('/').slice(0, -1));
  } else {
    const queue: Array<{ entry: FileSystemEntry; folders: string[] }> = entries.map((entry) => ({
      entry,
      folders: [],
    }));
    for (let i = 0; i < queue.length && contents.files.length < 10_001; i++) {
      const { entry, folders } = queue[i];
      const displayPath = [prefix, ...folders, entry.name].join('\\');
      try {
        if (entry.isFile) {
          const file = await new Promise<File>((resolve, reject) =>
            (entry as FileSystemFileEntry).file(resolve, reject),
          );
          add(file, folders);
        } else if (entry.isDirectory && folders.length <= 32) {
          const path = [...folders, entry.name];
          if (!folders.length) roots.add(folderId(path));
          const reader = (entry as FileSystemDirectoryEntry).createReader();
          for (;;) {
            const children = await new Promise<FileSystemEntry[]>((resolve, reject) =>
              reader.readEntries(resolve, reject),
            );
            if (!children.length) break;
            for (const child of children) queue.push({ entry: child, folders: path });
          }
        } else {
          contents.notices.push({ displayPath, reason: entry.isDirectory ? 'depth' : 'unsupported' });
        }
      } catch {
        contents.notices.push({ displayPath, reason: 'unreadable' });
      }
    }
  }
  contents.roots = [...roots];
  return contents;
}
