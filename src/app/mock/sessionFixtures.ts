import type { FileItem, FolderNode, Id, PickKind, ScanNotice, SessionKind } from '../../lib/types';
import { sampleFiles } from './engine';
import type { DropContents } from './sessionBrowserDrop';

export interface MockSession {
  id: Id;
  kind: SessionKind;
  revision: number;
  selectionRevision: number;
  selected: Id[];
  roots: Id[];
  individual: Id[];
  recursive: boolean;
  excludedFolders: Id[];
  notices: ScanNotice[];
}

export const folderRoots = ['browser-documents', 'browser-photos'];
const paths = ['C:\\Projects\\Documents', 'C:\\Projects\\Photos'];
const names = [
  ['회의록.pdf', '견적서_최종.pdf', '분기 보고서.docx', '서명 계약서.pdf'],
  ['IMG_0101.JPG', 'IMG_0102.HEIC', 'DSC0003.JPG', '행사 사진.JPG'],
];

export function browserFiles(): FileItem[] {
  return folderRoots.flatMap((root, group) =>
    names[group].map((name, index) => ({
      id: root + '-' + index,
      name,
      folderIds: index < 3 ? [root] : [root, root + '-archive'],
      storage: 'ntfs' as const,
      displayParent: paths[group] + (index < 3 ? '' : '\\Archive'),
      sizeBytes: String(1024 * (index + 5)),
      modifiedAtMs: Date.UTC(2026, 10, 28 + index, 9),
      createdAtMs: Date.UTC(2026, 10, 26 + index, 9),
      exifDate: group === 1 ? '2026-11-28' : null,
      exifState: group === 1 ? ('found' as const) : ('missing' as const),
    })),
  );
}

export function initialDisk(kind: SessionKind): FileItem[] {
  return kind === 'sample' ? sampleFiles() : browserFiles();
}

export function visibleFiles(session: MockSession, disk: FileItem[]): FileItem[] {
  const individual = new Set(session.individual);
  const roots = new Set(session.roots);
  const excluded = new Set(session.excludedFolders);
  return disk.filter(
    (file) =>
      individual.has(file.id) ||
      (!file.folderIds.some((folder) => excluded.has(folder)) &&
        (session.recursive
          ? file.folderIds.some((folder) => roots.has(folder))
          : roots.has(file.folderIds.at(-1)!))),
  );
}

export function visibleFolders(session: MockSession, disk: FileItem[]): FolderNode[] {
  const visible = visibleFiles(session, disk);
  const folders = new Map<Id, FolderNode>();
  for (const [index, file] of visible.entries()) {
    const included = index < 10_000;
    file.folderIds.forEach((id, i) => {
      const existing = folders.get(id);
      if (existing) {
        if (included) existing.fileCount++;
        else existing.truncated = true;
        return;
      }
      const depth = file.folderIds.length - i - 1;
      const path = file.displayParent.split('\\');
      folders.set(id, {
        id,
        parentId: i ? file.folderIds[i - 1] : null,
        displayPath: path.slice(0, path.length - depth).join('\\'),
        storage: file.storage,
        fileCount: included ? 1 : 0,
        truncated: !included,
      });
    });
  }
  return [...folders.values()];
}

export interface Intake {
  sessionId: Id;
  kind: PickKind;
  targets: Id[];
  drop?: DropContents;
  unreadable?: boolean;
}
