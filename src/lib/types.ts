export type Id = string;
export type ConflictPolicy = 'autoResolve' | 'block' | 'skipErrors';
export type UndoScope = 'all' | 'eligible';
export type Language = 'system' | 'ko' | 'en' | 'ja' | 'zh';
export const LANGUAGE_PREFERENCES: readonly Language[] = ['system', 'ko', 'en', 'ja', 'zh'];
export type Storage = 'ntfs' | 'exfat' | 'fat32' | 'smb' | 'oneDrive';

export interface FolderNode {
  id: Id;
  parentId: Id | null;
  displayPath: string;
  storage: Storage;
  fileCount: number;
  truncated: boolean;
}

export type Side = 'prefix' | 'suffix';

export interface FileItem {
  id: Id;
  name: string;
  folderIds: Id[];
  storage: Storage;
  displayParent: string;
  sizeBytes: string;
  modifiedAtMs: number | null;
  createdAtMs: number | null;
  exifDate: string | null;
  exifState: 'pending' | 'found' | 'missing' | 'unreadable';
}

type RuleBody =
  | {
      type: 'date';
      source: 'today' | 'modified' | 'created' | 'exif';
      format: string;
      side: Side;
      separator: string;
    }
  | {
      type: 'fixedDate';
      date: string;
      confirmOnPresetLoad: true;
      format: string;
      side: Side;
      separator: string;
    }
  | { type: 'trimEnd'; count: number }
  | { type: 'replaceAllName'; text: string }
  | { type: 'normalizeNfc' }
  | {
      type: 'sequence';
      start: number;
      step: number;
      width: number;
      position: Side | 'replace';
      separator: string;
    }
  | {
      type: 'replace';
      find: string;
      replacement: string;
      regex: boolean;
      caseSensitive: boolean;
      match: 'first' | 'all';
    }
  | {
      type: 'insert';
      position: 'front' | 'back' | 'index';
      index: number;
      text: string;
    }
  | { type: 'remove'; index: number; count: number }
  | { type: 'removeParentheses' }
  | { type: 'whitespace'; replacement: string; trimEdges: boolean }
  | { type: 'mapChars'; characters: string; replacement: string }
  | { type: 'letterCase'; style: 'lower' | 'upper' | 'title' }
  | { type: 'extension'; action: 'lower' | 'upper' }
  | { type: 'extensionSet'; value: string };

export type RenameRule = { id: Id; enabled: boolean } & RuleBody;

export type ConflictKind =
  | 'emptyName'
  | 'invalidCharacter'
  | 'reservedName'
  | 'trailingDotOrSpace'
  | 'componentTooLong'
  | 'pathTooLong'
  | 'duplicateTarget'
  | 'targetOccupied'
  | 'sourceMissing'
  | 'sourceChanged'
  | 'locked'
  | 'accessDenied'
  | 'unsupportedEntry'
  | 'unavailableMetadata'
  | 'ruleLimit'
  | 'laterBatch'
  | 'io';

export type WarningKind =
  | 'legacyPathLength'
  | 'extensionChange'
  | 'exifFallback'
  | 'modifiedContent';

export interface AutoResolveDetail {
  reason:
    | 'emptyName'
    | 'invalidCharacter'
    | 'reservedName'
    | 'trailingDotOrSpace'
    | 'componentTooLong'
    | 'duplicateTarget'
    | 'targetOccupied';
  before: string;
  after: string;
}

export interface TraceStep {
  ruleId: Id | null;
  kind: 'rule' | 'autoResolve';
  enabled: boolean;
  before: string;
  after: string;
}

export interface DiffSegment {
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
}

export interface PreviewRow {
  fileId: Id;
  before: string;
  after: string | null;
  status: 'pending' | 'unchanged' | 'changed' | 'blocked' | 'skipped';
  autoResolved: AutoResolveDetail[];
  diff: DiffSegment[];
  conflicts: ConflictKind[];
  invalidRanges: Array<{ start: number; end: number }>;
  warnings: WarningKind[];
}

export interface RenameBatchPlan {
  planId: Id;
  sessionId: Id;
  revision: number;
  requestId: Id;
  conflictPolicy: ConflictPolicy;
  selectionRevision: number;
  ready: boolean;
  totals: Record<PreviewRow['status'] | 'autoResolved', number>;
  warnings: Partial<Record<WarningKind, number>>;
}

export type Outcome =
  | 'succeeded'
  | 'partial'
  | 'rolledBack'
  | 'recoveryRequired'
  | 'cancelled';

export interface ExecutionResult {
  operationId: Id;
  batchId: Id;
  outcome: Outcome;
  applied: number;
  unchanged: number;
  skipped: number;
  unresolved: number;
}

export interface UndoBatchRecord {
  batchId: Id;
  displayParents: string[];
  rulesSnapshot: RenameRule[];
  startedAtMs: number;
  completedAtMs: number | null;
  state: 'inProgress' | 'completed' | 'partial' | 'undone' | 'recoveryRequired';
  applied: number;
  undone: number;
  remaining: number;
}

export type SortOrder =
  | { by: 'name' | 'modified' | 'size'; direction: 'asc' | 'desc' }
  | { by: 'manual' };

export interface Preset {
  id: Id;
  name: string;
  builtIn: boolean;
  sort: SortOrder;
  rules: RenameRule[];
}

export interface AppSettings {
  schemaVersion: 1;
  theme: 'system' | 'light' | 'dark';
  language: Language;
  includeSubfolders: boolean;
  conflictPolicy: ConflictPolicy;
}

export interface ScanNotice {
  displayPath: string;
  reason: 'depth' | 'limit' | 'reparse' | 'unreadable' | 'unsupported';
}

export interface ScanResult {
  revision: number;
  count: number;
  truncated: boolean;
  rootsTruncated: Id[];
  notices: ScanNotice[];
}

export interface Progress {
  operationId: Id;
  seq: number;
  phase:
    | 'checking'
    | 'staging'
    | 'publishing'
    | 'rollingBack'
    | 'recovering'
    | 'finished';
  completed: number;
  total: number;
}

export interface EntryResult {
  entryId: Id;
  fileId: Id | null;
  undoState: 'eligible' | 'held' | 'undone' | 'ineligible';
  warnings: WarningKind[];
  autoResolved: AutoResolveDetail[];
  before: string;
  after: string | null;
  displayParent: string;
  status: 'applied' | 'unchanged' | 'skipped' | 'unresolved';
  reason: ConflictKind | 'dependency' | 'cancelled' | 'rollback' | null;
}

export type ErrorCode =
  | 'invalidInput'
  | 'forbidden'
  | 'busy'
  | 'stalePlan'
  | 'conflict'
  | 'invalidRule'
  | 'invalidCapture'
  | 'journalUnavailable'
  | 'recoveryRequired'
  | 'notFound'
  | 'io';

export interface AppError {
  code: ErrorCode;
  params: Record<string, string | number>;
  fileId: Id | null;
  ruleId: Id | null;
  osCode: number | null;
}

export interface SessionOpenResult {
  sessionId: Id;
  revision: number;
  recoveryIds: Id[];
}

export interface UndoInspection {
  checkId: Id;
  eligible: number;
  held: number;
  warnings: WarningKind[];
}

export interface OperationStatus {
  progress: Progress;
  result: ExecutionResult | null;
}

export interface PreviewRowsPage {
  count: number;
  rows: PreviewRow[];
}

export interface HistoryRowsPage {
  count: number;
  rows: EntryResult[];
}

export type SessionKind = 'files' | 'sample';
export type PickKind = 'files' | 'folder';
