import type {
  AppError,
  AppSettings,
  EntryResult,
  ErrorCode,
  ExecutionResult,
  FileItem,
  Id,
  Preset,
  Progress,
  SessionKind,
  UndoBatchRecord,
} from '../../lib/types';
import { initialDisk } from './sessionFixtures';

export function fail(code: ErrorCode): never {
  throw { code, params: {}, fileId: null, ruleId: null, osCode: null } satisfies AppError;
}

export interface JournalRow extends EntryResult {
  originalId: Id;
  sizeBytes: string;
  modifiedAtMs: number | null;
}

export interface JournalBatch {
  summary: UndoBatchRecord;
  kind: SessionKind;
  rows: JournalRow[];
}

export interface JournalOperation {
  kind: SessionKind;
  signature: string;
  progress: Progress;
  result: ExecutionResult;
  rows: EntryResult[];
}

export interface Snapshot {
  version: 1;
  settings: AppSettings;
  presets: Preset[];
  hiddenBuiltIns: Id[];
  disks: Record<SessionKind, FileItem[]>;
  history: JournalBatch[];
  operations: JournalOperation[];
}

export const snapshotKey = 'rename-box.browser.v1';

export function freshSnapshot(): Snapshot {
  return {
    version: 1,
    settings: {
      schemaVersion: 1,
      theme: 'system',
      language: 'system',
      includeSubfolders: false,
      conflictPolicy: 'autoResolve',
    },
    presets: [],
    hiddenBuiltIns: [],
    disks: { sample: initialDisk('sample'), files: initialDisk('files') },
    history: [],
    operations: [],
  };
}

export const normalized = (name: string) => name.normalize('NFC').toUpperCase();
export const location = (parent: string, name: string) => normalized(parent) + '\u0000' + normalized(name);

export function entryView(entry: JournalRow): EntryResult {
  const { entryId, fileId, undoState, warnings, autoResolved, before, after, displayParent, status, reason } =
    entry;
  return { entryId, fileId, undoState, warnings, autoResolved, before, after, displayParent, status, reason };
}

export function inspectEntries(state: Snapshot, batch: JournalBatch): EntryResult[] {
  const disk = state.disks[batch.kind];
  const occupants = new Map<string, FileItem>();
  const ambiguous = new Set<string>();
  for (const file of disk) {
    const key = location(file.displayParent, file.name);
    if (occupants.has(key)) ambiguous.add(key);
    occupants.set(key, file);
  }
  const later = new Set<Id>();
  for (const other of state.history) {
    if (other.summary.batchId === batch.summary.batchId) break;
    if (other.kind !== batch.kind) continue;
    for (const row of other.rows) {
      if (row.status === 'applied' && row.undoState !== 'undone') later.add(row.originalId);
    }
  }
  const entries = batch.rows.map((source) => {
    const row = entryView(source);
    if (row.status !== 'applied' || row.undoState === 'undone') return row;
    row.warnings = [];
    const sourceKey = location(row.displayParent, row.after!);
    const current = occupants.get(sourceKey);
    row.fileId = current?.id ?? null;
    row.reason = later.has(source.originalId)
      ? 'laterBatch'
      : ambiguous.has(sourceKey)
        ? 'duplicateTarget'
        : !current
          ? 'sourceMissing'
          : null;
    row.undoState = row.reason ? 'held' : 'eligible';
    if (
      current &&
      (current.id !== source.originalId ||
        current.sizeBytes !== source.sizeBytes ||
        current.modifiedAtMs !== source.modifiedAtMs)
    )
      row.warnings.push('modifiedContent');
    return row;
  });

  // A cycle can vacate its original names together. A held member blocks its dependents.
  const movers = new Map(
    entries.filter((row) => row.undoState === 'eligible').map((row) => [row.fileId, row]),
  );
  const dependents = new Map<Id, EntryResult[]>();
  const blocked: EntryResult[] = [];
  for (const row of movers.values()) {
    const target = location(row.displayParent, row.before);
    const occupying = occupants.get(target);
    if (ambiguous.has(target)) {
      row.reason = 'targetOccupied';
      blocked.push(row);
      continue;
    }
    if (!occupying || occupying.id === row.fileId) continue;
    if (!movers.has(occupying.id)) {
      row.reason = 'targetOccupied';
      blocked.push(row);
    } else {
      const waiting = dependents.get(occupying.id) ?? [];
      waiting.push(row);
      dependents.set(occupying.id, waiting);
    }
  }
  for (let index = 0; index < blocked.length; index++) {
    const row = blocked[index];
    row.undoState = 'held';
    for (const dependent of dependents.get(row.fileId!) ?? []) {
      if (dependent.reason) continue;
      dependent.reason = 'dependency';
      blocked.push(dependent);
    }
  }
  return entries;
}

export function resolveRecovery(state: Snapshot, operation: JournalOperation, dismiss: boolean) {
  if (operation.result.outcome !== 'recoveryRequired') {
    if (dismiss && !(operation.result.outcome === 'partial' && operation.result.unresolved > 0))
      fail('conflict');
    return operation.result;
  }
  const batch = state.history.find((b) => b.summary.batchId === operation.result.batchId) ?? fail('notFound');
  if (dismiss) {
    operation.result.outcome = 'partial';
    batch.summary.state = 'partial';
    batch.summary.completedAtMs = Date.now();
    return operation.result;
  }
  const sources = new Map(batch.rows.map((row) => [row.entryId, row]));
  const disk = state.disks[operation.kind];
  const files = new Map(disk.map((file) => [file.id, file]));
  const forward = operation.result.batchId === operation.result.operationId;
  const pending = operation.rows.filter((row) => row.status === 'unresolved' || row.status === 'applied');
  // Reuse the undo occupancy graph so recovery can roll back swaps without overwriting an occupant.
  const toRestore: JournalRow[] = [];
  for (const row of pending) {
    const original = sources.get(row.entryId) ?? fail('journalUnavailable');
    if (
      files.get(original.originalId)?.name === row.before &&
      files.get(original.originalId)?.displayParent === row.displayParent
    ) {
      Object.assign(row, { status: 'skipped', reason: 'rollback', undoState: 'ineligible' });
    } else {
      toRestore.push({ ...original, ...row, status: 'applied', undoState: 'eligible' });
    }
  }
  if (toRestore.length) {
    const candidates = new Map(pending.map((row) => [row.entryId, row]));
    for (const check of inspectEntries(state, { ...batch, rows: toRestore })) {
      const row = candidates.get(check.entryId)!;
      Object.assign(row, { fileId: check.fileId, warnings: check.warnings });
      if (check.undoState === 'eligible') {
        files.get(check.fileId!)!.name = row.before;
        Object.assign(row, { status: 'skipped', reason: 'rollback', undoState: 'ineligible' });
      } else {
        Object.assign(row, { status: 'unresolved', reason: check.reason, undoState: 'held' });
      }
    }
  }
  for (const row of pending) {
    const original = sources.get(row.entryId)!;
    if (forward) Object.assign(original, row);
    else if (row.status === 'skipped' && row.reason === 'rollback') original.undoState = 'eligible';
    else if (row.status === 'skipped' || row.status === 'unresolved') {
      original.undoState = 'held';
      original.reason = row.reason;
    }
  }
  const unresolved = operation.rows.filter((row) => row.status === 'unresolved').length;
  const applied = operation.rows.filter((row) => row.status === 'applied').length;
  Object.assign(operation.result, {
    outcome: unresolved ? 'recoveryRequired' : 'rolledBack',
    applied,
    unresolved,
    skipped: operation.rows.filter((row) => row.status === 'skipped').length,
  });
  batch.summary.applied = batch.rows.filter((row) => row.status === 'applied').length;
  batch.summary.undone = batch.rows.filter((row) => row.undoState === 'undone').length;
  batch.summary.remaining = batch.summary.applied - batch.summary.undone;
  batch.summary.state = unresolved ? 'recoveryRequired' : 'partial';
  batch.summary.completedAtMs = unresolved ? null : Date.now();
  operation.progress = {
    ...operation.progress,
    seq: operation.progress.seq + 1,
    phase: 'finished',
    completed: operation.rows.length - unresolved,
    total: operation.rows.length,
  };
  return operation.result;
}
