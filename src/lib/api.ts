import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  AppError,
  AppSettings,
  ConflictPolicy,
  EntryResult,
  ExecutionResult,
  FileItem,
  FolderNode,
  HistoryRowsPage,
  Id,
  OperationStatus,
  PickKind,
  Preset,
  PreviewRow,
  PreviewRowsPage,
  Progress,
  RenameBatchPlan,
  RenameRule,
  ScanResult,
  SessionKind,
  SessionOpenResult,
  TraceStep,
  UndoBatchRecord,
  UndoInspection,
  UndoScope,
  WarningKind,
} from './types';

export interface BackendApi {
  openSession(kind: SessionKind): Promise<SessionOpenResult>;
  getSystemLocale(): Promise<string>;
  pickPaths(sessionId: Id, kind: PickKind): Promise<Id | null>;
  pendingIntakes(sessionId: Id): Promise<Id[]>;
  scanPaths(sessionId: Id, intakeId: Id, includeSubfolders: boolean): Promise<ScanResult>;
  addFolders(sessionId: Id, intakeId: Id, includeSubfolders: boolean): Promise<ScanResult>;
  removeFolder(sessionId: Id, folderId: Id): Promise<ScanResult>;
  rescanSession(sessionId: Id, includeSubfolders: boolean): Promise<ScanResult>;
  listFolders(
    sessionId: Id,
    revision: number,
    parentId: Id | null,
    offset: number,
    limit: number,
  ): Promise<FolderNode[]>;
  listFiles(sessionId: Id, revision: number, offset: number, limit: number): Promise<FileItem[]>;
  syncSelection(
    sessionId: Id,
    revision: number,
    orderedFileIds: Id[],
  ): Promise<{ selectionRevision: number }>;
  previewBatch(
    sessionId: Id,
    revision: number,
    selectionRevision: number,
    requestId: Id,
    rules: RenameRule[],
    conflictPolicy: ConflictPolicy,
  ): Promise<RenameBatchPlan>;
  previewVirtual(
    sessionId: Id,
    revision: number,
    selectionRevision: number,
    requestId: Id,
    rules: RenameRule[],
    conflictPolicy: ConflictPolicy,
  ): Promise<RenameBatchPlan>;
  previewRows(
    planId: Id,
    status: PreviewRow['status'] | null,
    warning: WarningKind | null,
    query: string | null,
    autoResolvedOnly: boolean,
    offset: number,
    limit: number,
  ): Promise<PreviewRowsPage>;
  previewTrace(planId: Id, fileId: Id): Promise<TraceStep[]>;
  executeBatch(
    planId: Id,
    operationId: Id,
    acceptTruncation: boolean,
    acknowledgedWarnings: WarningKind[],
  ): Promise<ExecutionResult>;
  inspectUndo(batchId: Id): Promise<UndoInspection>;
  undoCheckRows(checkId: Id, offset: number, limit: number): Promise<EntryResult[]>;
  undoBatch(
    batchId: Id,
    checkId: Id,
    operationId: Id,
    scope: UndoScope,
    acknowledgedWarnings: WarningKind[],
  ): Promise<ExecutionResult>;
  listHistory(): Promise<UndoBatchRecord[]>;
  historyRows(batchId: Id, offset: number, limit: number): Promise<HistoryRowsPage>;
  recoverBatch(operationId: Id): Promise<ExecutionResult>;
  dismissRecovery(operationId: Id): Promise<void>;
  resetJournal(): Promise<void>;
  operationStatus(operationId: Id): Promise<OperationStatus>;
  operationRows(operationId: Id, offset: number, limit: number): Promise<EntryResult[]>;
  cancelCheck(operationId: Id): Promise<boolean>;
  listPresets(): Promise<Preset[]>;
  savePreset(preset: Preset): Promise<Preset>;
  deletePreset(id: Id): Promise<void>;
  restoreDefaultPresets(): Promise<Preset[]>;
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<AppSettings>;
  onIntake?(cb: (intakeId: Id) => void): Promise<UnlistenFn>;
  onSessionChanged?(cb: (payload: { sessionId: Id; revision: number }) => void): Promise<UnlistenFn>;
  onProgress?(cb: (progress: Progress) => void): Promise<UnlistenFn>;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isAppError(value: unknown): value is AppError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof (value as { code: unknown }).code === 'string'
  );
}

const tauriApi: BackendApi = {
  openSession: (kind) => invoke('open_session', { kind }),
  getSystemLocale: () => invoke('get_system_locale'),
  pickPaths: (sessionId, kind) => invoke('pick_paths', { sessionId, kind }),
  pendingIntakes: (sessionId) => invoke('pending_intakes', { sessionId }),
  scanPaths: (sessionId, intakeId, includeSubfolders) =>
    invoke('scan_paths', { sessionId, intakeId, includeSubfolders }),
  addFolders: (sessionId, intakeId, includeSubfolders) =>
    invoke('add_folders', { sessionId, intakeId, includeSubfolders }),
  removeFolder: (sessionId, folderId) => invoke('remove_folder', { sessionId, folderId }),
  rescanSession: (sessionId, includeSubfolders) =>
    invoke('rescan_session', { sessionId, includeSubfolders }),
  listFolders: (sessionId, revision, parentId, offset, limit) =>
    invoke('list_folders', { sessionId, revision, parentId, offset, limit }),
  listFiles: (sessionId, revision, offset, limit) =>
    invoke('list_files', { sessionId, revision, offset, limit }),
  syncSelection: (sessionId, revision, orderedFileIds) =>
    invoke('sync_selection', { sessionId, revision, orderedFileIds }),
  previewBatch: (sessionId, revision, selectionRevision, requestId, rules, conflictPolicy) =>
    invoke('preview_batch', {
      sessionId,
      revision,
      selectionRevision,
      requestId,
      rules,
      conflictPolicy,
    }),
  previewVirtual: (sessionId, revision, selectionRevision, requestId, rules, conflictPolicy) =>
    invoke('preview_virtual', {
      sessionId,
      revision,
      selectionRevision,
      requestId,
      rules,
      conflictPolicy,
    }),
  previewRows: (planId, status, warning, query, autoResolvedOnly, offset, limit) =>
    invoke('preview_rows', {
      planId,
      status,
      warning,
      query,
      autoResolvedOnly,
      offset,
      limit,
    }),
  previewTrace: (planId, fileId) => invoke('preview_trace', { planId, fileId }),
  executeBatch: (planId, operationId, acceptTruncation, acknowledgedWarnings) =>
    invoke('execute_batch', { planId, operationId, acceptTruncation, acknowledgedWarnings }),
  inspectUndo: (batchId) => invoke('inspect_undo', { batchId }),
  undoCheckRows: (checkId, offset, limit) =>
    invoke('undo_check_rows', { checkId, offset, limit }),
  undoBatch: (batchId, checkId, operationId, scope, acknowledgedWarnings) =>
    invoke('undo_batch', { batchId, checkId, operationId, scope, acknowledgedWarnings }),
  listHistory: () => invoke('list_history'),
  historyRows: (batchId, offset, limit) => invoke('history_rows', { batchId, offset, limit }),
  recoverBatch: (operationId) => invoke('recover_batch', { operationId }),
  dismissRecovery: (operationId) => invoke('dismiss_recovery', { operationId }),
  resetJournal: () => invoke('reset_journal'),
  operationStatus: (operationId) => invoke('operation_status', { operationId }),
  operationRows: (operationId, offset, limit) =>
    invoke('operation_rows', { operationId, offset, limit }),
  cancelCheck: (operationId) => invoke('cancel_check', { operationId }),
  listPresets: () => invoke('list_presets'),
  savePreset: (preset) => invoke('save_preset', { preset }),
  deletePreset: (id) => invoke('delete_preset', { id }),
  restoreDefaultPresets: () => invoke('restore_default_presets'),
  getSettings: () => invoke('get_settings'),
  saveSettings: (settings) => invoke('save_settings', { settings }),
  onIntake: (cb) => listen<Id>('rename://intake', (e) => cb(e.payload)),
  onSessionChanged: (cb) =>
    listen<{ sessionId: Id; revision: number }>('rename://session-changed', (e) => cb(e.payload)),
  onProgress: (cb) => listen<Progress>('rename://progress', (e) => cb(e.payload)),
};

let overrideApi: BackendApi | null = null;

export function setBackendApi(api: BackendApi | null): void {
  overrideApi = api;
}

export function getBackendApi(): BackendApi {
  if (overrideApi) return overrideApi;
  if (isTauriRuntime()) return tauriApi;
  throw new Error('No browser mock backend registered. Call setBackendApi() before rendering outside Tauri.');
}
