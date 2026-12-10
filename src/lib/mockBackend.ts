import type { BackendApi } from './api';
import type {
  AppSettings,
  ConflictPolicy,
  EntryResult,
  ExecutionResult,
  FileItem,
  Id,
  PickKind,
  PreviewRow,
  Progress,
  RenameBatchPlan,
  RenameRule,
  ScanResult,
  SessionKind,
  TraceStep,
} from './types';
import { builtInPresets, evaluatePreview } from '../app/mock/engine';
import {
  folderRoots,
  visibleFiles,
  visibleFolders,
  type Intake,
  type MockSession,
} from '../app/mock/sessionFixtures';
import { readDrop } from '../app/mock/sessionBrowserDrop';
import { restoreSnapshot } from '../app/mock/sessionPersistence';
import {
  entryView,
  fail,
  freshSnapshot,
  inspectEntries,
  normalized,
  resolveRecovery,
  snapshotKey,
  type JournalBatch,
  type JournalOperation,
  type JournalRow,
  type Snapshot,
} from '../app/mock/sessionJournal';

interface CachedPlan {
  plan: RenameBatchPlan;
  rows: PreviewRow[];
  traces: Map<Id, TraceStep[]>;
  rules: RenameRule[];
  disk: FileItem[];
}

function page<T>(rows: T[], offset: number, limit: number): T[] {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1)
    fail('invalidInput');
  return structuredClone(rows.slice(offset, offset + Math.min(limit, 256)));
}

function validSettings(s: AppSettings): boolean {
  return (
    s.schemaVersion === 1 &&
    ['system', 'light', 'dark'].includes(s.theme) &&
    ['system', 'ko', 'en', 'ja', 'zh'].includes(s.language) &&
    typeof s.includeSubfolders === 'boolean' &&
    ['autoResolve', 'block', 'skipErrors'].includes(s.conflictPolicy)
  );
}

export function createMockBackend(
  storage: Pick<Storage, 'getItem' | 'setItem'> = window.localStorage,
): BackendApi {
  const sessions = new Map<Id, MockSession>();
  const plans = new Map<Id, CachedPlan>();
  const intakes = new Map<Id, Intake>();
  const intakeListeners = new Set<(id: Id) => void>();
  const consumed = new Map<Id, { sessionId: Id; result: ScanResult }>();
  const inspections = new Map<Id, { batchId: Id; rows: EntryResult[] }>();
  const sessionListeners = new Set<(event: { sessionId: Id; revision: number }) => void>();
  const progressListeners = new Set<(e: Progress) => void>();
  const inFlight = new Map<Id, Progress>();
  const cancelled = new Set<Id>();
  const running = new Map<Id, { signature: string; task: Promise<ExecutionResult> }>();
  let activeKind: SessionKind = 'files';
  let lastRaw: string | null = null;
  let snapshot = freshSnapshot();
  let corrupt: string | null = null;
  let backupNeeded: string | null = null;

  function backup(raw: string) {
    const prefix = snapshotKey + '.corrupt';
    let key = prefix;
    for (let i = 1; ; i++) {
      const existing = storage.getItem(key);
      if (existing === raw) return;
      if (existing === null) {
        storage.setItem(key, raw);
        return;
      }
      key = prefix + '.' + i;
    }
  }

  function read(): Snapshot {
    try {
      const raw = storage.getItem(snapshotKey);
      if (raw !== lastRaw) {
        const restored = restoreSnapshot(raw, snapshot);
        corrupt = restored.corrupt ? raw : null;
        backupNeeded = restored.corrupt || restored.damagedPresets ? raw : null;
        if (backupNeeded !== null) {
          try {
            backup(backupNeeded);
            backupNeeded = null;
          } catch {
            /* Retry before the next durable write. */
          }
        }
        snapshot = restored.next;
        lastRaw = raw;
      }
      return snapshot;
    } catch {
      return fail('journalUnavailable');
    }
  }

  function transaction<T>(change: (draft: Snapshot) => T, memoryOnly = false, reset = false): Promise<T> {
    const apply = () => {
      const draft = structuredClone(read());
      const value = change(draft);
      if (reset && corrupt === null) return value;
      if (!memoryOnly && (corrupt === null || reset)) {
        const durable = {
          ...draft,
          disks: { ...draft.disks, sample: [] },
          history: draft.history.filter((batch) => batch.kind === 'files'),
          operations: draft.operations.filter((op) => op.kind === 'files'),
        };
        const raw = JSON.stringify(durable);
        try {
          if (backupNeeded !== null) backup(backupNeeded);
          storage.setItem(snapshotKey, raw);
        } catch {
          return fail('journalUnavailable');
        }
        lastRaw = raw;
        corrupt = null;
        backupNeeded = null;
      }
      snapshot = draft;
      return structuredClone(value);
    };
    if (navigator.locks) return navigator.locks.request(snapshotKey, apply);
    return Promise.resolve().then(apply);
  }

  function session(id: Id, revision?: number) {
    const value = sessions.get(id) ?? fail('forbidden');
    if (revision !== undefined && revision !== value.revision) fail('stalePlan');
    return value;
  }
  function open(kind: SessionKind): MockSession {
    const existing = [...sessions.values()].find((s) => s.kind === kind);
    if (existing) return existing;
    const disk = read().disks[kind];
    const s: MockSession = {
      id: crypto.randomUUID(),
      kind,
      revision: 1,
      selectionRevision: 0,
      selected: [],
      roots: kind === 'sample' ? [...new Set(disk.map((f) => f.folderIds[0]))] : [],
      individual: [],
      recursive: false,
      excludedFolders: [],
      notices: [],
    };
    sessions.set(s.id, s);
    return s;
  }
  function dragOver(event: DragEvent) {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  }
  function dropped(event: DragEvent) {
    const transfer = event.dataTransfer;
    if (!transfer || (!transfer.files.length && !transfer.types.includes('Files'))) return;
    event.preventDefault();
    const id = crypto.randomUUID(),
      sessionId = open('files').id;
    void readDrop(transfer)
      .then(
        (drop) => {
          intakes.set(id, { sessionId, kind: 'files', targets: [], drop });
        },
        () => {
          intakes.set(id, { sessionId, kind: 'files', targets: [], unreadable: true });
        },
      )
      .then(() => {
        for (const cb of intakeListeners) cb(id);
      });
  }
  function invalidate(s: MockSession) {
    for (const [key, cached] of plans) if (cached.plan.sessionId === s.id) plans.delete(key);
  }
  function changed(s: MockSession) {
    invalidate(s);
    s.revision++;
    for (const listener of sessionListeners) listener({ sessionId: s.id, revision: s.revision });
  }
  function diskChanged(kind: SessionKind) {
    for (const s of sessions.values()) if (s.kind === kind) changed(s);
  }
  function scanResult(s: MockSession): ScanResult {
    const all = visibleFiles(s, read().disks[s.kind]);
    const truncated = all.length > 10_000;
    return {
      revision: s.revision,
      count: Math.min(10_000, all.length),
      truncated,
      rootsTruncated: truncated ? [...new Set(all.slice(10_000).flatMap((f) => f.folderIds))] : [],
      notices: [
        ...s.notices,
        ...(truncated ? [{ displayPath: all[10_000].displayParent, reason: 'limit' as const }] : []),
      ],
    };
  }
  async function scan(id: Id, intakeId: Id, recursive: boolean, expected?: PickKind) {
    const s = session(id);
    const previous = consumed.get(intakeId);
    if (previous?.sessionId === id) return structuredClone(previous.result);
    const input = intakes.get(intakeId);
    if (!input || input.sessionId !== id || (expected && input.kind !== expected)) fail('forbidden');
    s.notices = input.unreadable
      ? [{ displayPath: 'Browser', reason: 'unreadable' }]
      : (input.drop?.notices ?? []);
    if (input.drop) {
      const drop = input.drop;
      await transaction((state) => {
        const existing = new Map(state.disks.files.map((file) => [file.id, file]));
        for (const file of drop.files) {
          const previousFile = existing.get(file.id);
          if (previousFile) {
            previousFile.modifiedAtMs = file.modifiedAtMs;
            previousFile.sizeBytes = file.sizeBytes;
          } else {
            state.disks.files.push(file);
            existing.set(file.id, file);
          }
        }
      });
      s.roots = [...new Set([...s.roots, ...drop.roots])];
      s.individual = [...new Set([...s.individual, ...drop.individual])];
      s.excludedFolders = s.excludedFolders.filter((root) => !drop.roots.includes(root));
    }
    s.recursive = recursive;
    if (input.kind === 'folder') {
      s.roots = [...new Set([...s.roots, ...input.targets])];
      s.excludedFolders = s.excludedFolders.filter((root) => !input.targets.includes(root));
    } else s.individual = [...new Set([...s.individual, ...input.targets])];
    intakes.delete(intakeId);
    changed(s);
    const result = scanResult(s);
    consumed.set(intakeId, { sessionId: id, result });
    return structuredClone(result);
  }
  function preview(
    kind: SessionKind,
    id: Id,
    revision: number,
    selectionRevision: number,
    requestId: Id,
    rules: RenameRule[],
    conflictPolicy: ConflictPolicy,
  ) {
    const s = session(id, revision);
    if (kind !== s.kind || selectionRevision !== s.selectionRevision) fail('stalePlan');
    invalidate(s);
    const disk = read().disks[kind];
    const { rows, traces } = evaluatePreview(disk, s.selected, rules, conflictPolicy);
    const plan: RenameBatchPlan = {
      planId: crypto.randomUUID(),
      sessionId: id,
      revision,
      selectionRevision,
      requestId,
      conflictPolicy,
      ready: !rows.some((row) => row.status === 'pending'),
      totals: { pending: 0, changed: 0, unchanged: 0, blocked: 0, skipped: 0, autoResolved: 0 },
      warnings: {},
    };
    for (const row of rows) {
      plan.totals[row.status]++;
      if (row.autoResolved.length) plan.totals.autoResolved++;
      for (const w of new Set(row.warnings)) plan.warnings[w] = (plan.warnings[w] ?? 0) + 1;
    }
    plans.set(plan.planId, { plan, rows, traces, rules: structuredClone(rules), disk });
    return structuredClone(plan);
  }
  function findBatch(batchId: Id, state = read()) {
    return state.history.find((b) => b.summary.batchId === batchId) ?? fail('notFound');
  }
  function findOperation(operationId: Id) {
    return read().operations.find((op) => op.result.operationId === operationId) ?? fail('notFound');
  }
  function progress(
    operationId: Id,
    phase: Progress['phase'],
    seq: number,
    completed: number,
    total: number,
  ) {
    const value = { operationId, phase, seq, completed, total };
    inFlight.set(operationId, value);
    for (const listener of progressListeners) listener({ ...value });
    return value;
  }
  function operation(
    operationId: Id,
    signature: string,
    targetKind: SessionKind,
    perform: (state: Snapshot) => {
      rows: EntryResult[];
      result: ExecutionResult;
      kind: SessionKind;
    },
    checkRows: () => EntryResult[],
  ): Promise<ExecutionResult> {
    const previous = running.get(operationId);
    if (previous) {
      if (previous.signature !== signature) fail('invalidInput');
      return previous.task;
    }
    if (running.size) fail('busy');
    const durable = read();
    if (corrupt !== null) fail('journalUnavailable');
    const replay = durable.operations.find((op) => op.result.operationId === operationId);
    if (replay) {
      if (replay.signature !== signature) fail('invalidInput');
      return Promise.resolve(structuredClone(replay.result));
    }
    if (durable.operations.some((op) => op.kind === targetKind && op.result.outcome === 'recoveryRequired'))
      fail('recoveryRequired');
    let changedKind: SessionKind | undefined;
    // Give a click or key event a turn before the atomic commit.
    const task = new Promise<void>((resolve) => setTimeout(resolve, 0))
      .then(() =>
        transaction((state) => {
          if (corrupt !== null) fail('journalUnavailable');
          const existing = state.operations.find((op) => op.result.operationId === operationId);
          if (existing) {
            if (existing.signature !== signature) fail('invalidInput');
            return existing.result;
          }
          if (
            state.operations.some((op) => op.kind === targetKind && op.result.outcome === 'recoveryRequired')
          )
            fail('recoveryRequired');
          if (cancelled.delete(operationId)) {
            const rows = checkRows().map(
              (row): EntryResult => ({
                ...row,
                reason: 'cancelled',
                status: 'skipped',
                undoState: 'ineligible',
              }),
            );
            const result: ExecutionResult = {
              operationId,
              batchId: operationId,
              outcome: 'cancelled',
              applied: 0,
              skipped: rows.length,
              unchanged: 0,
              unresolved: 0,
            };
            state.operations.push({
              kind: targetKind,
              signature,
              result,
              rows,
              progress: {
                operationId,
                seq: 2,
                phase: 'finished',
                completed: 0,
                total: rows.length,
              },
            });
            return result;
          }
          const { result, rows, kind } = perform(state);
          changedKind = kind;
          progress(operationId, 'publishing', 2, 0, rows.length);
          const entry: JournalOperation = {
            kind,
            signature,
            result,
            rows,
            progress: { operationId, seq: 3, phase: 'finished', completed: rows.length, total: rows.length },
          };
          state.operations.push(entry);
          const retained = new Set(state.history.map((b) => b.summary.batchId));
          state.operations = state.operations.filter((op) => retained.has(op.result.batchId));
          return result;
        }, targetKind === 'sample'),
      )
      .then((result) => {
        if (changedKind !== undefined) diskChanged(changedKind);
        const final = findOperation(operationId).progress;
        for (const listener of progressListeners) listener({ ...final });
        return result;
      })
      .finally(() => {
        inFlight.delete(operationId);
        cancelled.delete(operationId);
        running.delete(operationId);
      });
    running.set(operationId, { task, signature });
    progress(operationId, 'checking', 1, 0, 0);
    return task;
  }

  return {
    async openSession(kind) {
      if (activeKind !== kind) {
        plans.clear();
        inspections.clear();
      }
      const s = open(kind);
      activeKind = kind;
      const state = read();
      const recoveryIds =
        corrupt !== null
          ? ['__journal_corrupt__']
          : state.operations
              .filter((op) => op.kind === kind && op.result.outcome === 'recoveryRequired')
              .map((op) => op.result.operationId);
      return { sessionId: s.id, revision: s.revision, recoveryIds };
    },
    async getSystemLocale() {
      return navigator.languages[0] || navigator.language || 'en';
    },
    async pickPaths(id, kind) {
      const s = session(id);
      if (s.kind !== 'files') fail('forbidden');
      const disk = read().disks.files;
      const targets =
        kind === 'folder'
          ? [folderRoots.find((root) => !s.roots.includes(root)) ?? folderRoots[0]]
          : disk.length
            ? [disk.find((f) => !s.individual.includes(f.id))?.id ?? disk[0].id]
            : [];
      const token = crypto.randomUUID();
      intakes.set(token, { sessionId: id, kind, targets });
      return token;
    },
    async pendingIntakes(id) {
      session(id);
      return [...intakes].filter(([, input]) => input.sessionId === id).map(([token]) => token);
    },
    async addFolders(id, token, recursive) {
      return scan(id, token, recursive, 'folder');
    },
    async scanPaths(id, token, recursive) {
      return scan(id, token, recursive);
    },
    async removeFolder(id, root) {
      const s = session(id);
      const disk = read().disks[s.kind];
      if (!s.roots.includes(root) && !visibleFolders(s, disk).some((f) => f.id === root)) fail('notFound');
      if (s.roots.includes(root)) s.roots = s.roots.filter((item) => item !== root);
      else {
        s.excludedFolders.push(root);
        const members = new Set(disk.filter((f) => f.folderIds.includes(root)).map((f) => f.id));
        s.individual = s.individual.filter((id) => !members.has(id));
      }
      changed(s);
      return scanResult(s);
    },
    async rescanSession(id, recursive) {
      const s = session(id);
      s.recursive = recursive;
      changed(s);
      return scanResult(s);
    },
    async listFiles(id, revision, offset, limit) {
      const s = session(id, revision);
      return page(visibleFiles(s, read().disks[s.kind]).slice(0, 10_000), offset, limit);
    },
    async listFolders(id, revision, parent, offset, limit) {
      const s = session(id, revision);
      return page(
        visibleFolders(s, read().disks[s.kind]).filter((f) => f.parentId === parent),
        offset,
        limit,
      );
    },
    async syncSelection(id, revision, orderedFileIds) {
      const s = session(id, revision);
      const allowed = new Set(
        visibleFiles(s, read().disks[s.kind])
          .slice(0, 10_000)
          .map((f) => f.id),
      );
      if (
        new Set(orderedFileIds).size !== orderedFileIds.length ||
        orderedFileIds.some((item) => !allowed.has(item))
      )
        fail('invalidInput');
      s.selected = [...orderedFileIds];
      s.selectionRevision++;
      invalidate(s);
      return { selectionRevision: s.selectionRevision };
    },
    async previewBatch(...args) {
      return preview('files', ...args);
    },
    async previewVirtual(...args) {
      return preview('sample', ...args);
    },
    async previewRows(id, status, warning, query, auto, offset, limit) {
      const stored = plans.get(id) ?? fail('stalePlan');
      const search = normalized(query ?? '');
      const rows = stored.rows.filter(
        (row) =>
          (!status || row.status === status) &&
          (!warning || row.warnings.includes(warning)) &&
          (!auto || row.autoResolved.length > 0) &&
          (!search ||
            normalized(row.before).includes(search) ||
            normalized(row.after ?? '').includes(search)),
      );
      return { count: rows.length, rows: page(rows, offset, limit) };
    },
    async previewTrace(id, fileId) {
      const stored = plans.get(id) ?? fail('stalePlan');
      return structuredClone(stored.traces.get(fileId) ?? fail('notFound'));
    },
    async executeBatch(planId, operationId, acceptTruncation, acknowledged) {
      const cachedPlan = plans.get(planId);
      const kind = cachedPlan
        ? session(cachedPlan.plan.sessionId).kind
        : (read().operations.find((op) => op.result.operationId === operationId)?.kind ?? activeKind);
      return operation(
        operationId,
        JSON.stringify(['execute', planId, acceptTruncation, [...acknowledged].sort()]),
        kind,
        (state) => {
          const cached = plans.get(planId) ?? fail('stalePlan');
          const { plan, rows } = cached;
          const s = session(plan.sessionId, plan.revision);
          const disk = state.disks[s.kind];
          if (
            s.selectionRevision !== plan.selectionRevision ||
            JSON.stringify(disk) !== JSON.stringify(cached.disk)
          )
            fail('stalePlan');
          if (!plan.ready || !plan.totals.changed || (plan.conflictPolicy === 'block' && plan.totals.blocked))
            fail('conflict');
          if (
            (scanResult(s).truncated && !acceptTruncation) ||
            (plan.warnings.extensionChange && !acknowledged.includes('extensionChange')) ||
            (plan.warnings.legacyPathLength && !acknowledged.includes('legacyPathLength'))
          )
            fail('invalidInput');
          const files = new Map(disk.map((f) => [f.id, f]));
          const journal: JournalRow[] = rows.map((row) => {
            const file = files.get(row.fileId) ?? fail('stalePlan');
            const status =
              row.status === 'changed' ? 'applied' : row.status === 'unchanged' ? 'unchanged' : 'skipped';
            if (status === 'applied') file.name = row.after ?? fail('invalidInput');
            return {
              entryId: crypto.randomUUID(),
              fileId: file.id,
              originalId: file.id,
              sizeBytes: file.sizeBytes,
              modifiedAtMs: file.modifiedAtMs,
              undoState: status === 'applied' ? 'eligible' : 'ineligible',
              warnings: row.warnings,
              autoResolved: row.autoResolved,
              before: row.before,
              after: row.after,
              displayParent: file.displayParent,
              status,
              reason: row.conflicts[0] ?? null,
            };
          });
          const applied = plan.totals.changed;
          const skipped = plan.totals.skipped + plan.totals.blocked;
          const now = Date.now();
          const batch: JournalBatch = {
            kind: s.kind,
            rows: journal,
            summary: {
              batchId: operationId,
              displayParents: [...new Set(journal.map((r) => r.displayParent))],
              rulesSnapshot: cached.rules,
              startedAtMs: now,
              completedAtMs: now,
              applied,
              remaining: applied,
              undone: 0,
              state: skipped ? 'partial' : 'completed',
            },
          };
          state.history = [
            batch,
            ...state.history.filter((b) => b.kind === s.kind).slice(0, 49),
            ...state.history.filter((b) => b.kind !== s.kind),
          ];
          return {
            kind: s.kind,
            rows: journal.map(entryView),
            result: {
              operationId,
              batchId: operationId,
              outcome: skipped ? 'partial' : 'succeeded',
              applied,
              skipped,
              unchanged: plan.totals.unchanged,
              unresolved: 0,
            },
          };
        },
        () => {
          const parents = new Map(cachedPlan?.disk.map((file) => [file.id, file.displayParent]));
          return (cachedPlan?.rows ?? []).map((row) => ({
            entryId: crypto.randomUUID(),
            fileId: row.fileId,
            before: row.before,
            after: row.after,
            displayParent: parents.get(row.fileId) ?? '',
            warnings: row.warnings,
            autoResolved: row.autoResolved,
            status: 'skipped',
            undoState: 'ineligible',
            reason: 'cancelled',
          }));
        },
      );
    },
    async inspectUndo(batchId) {
      const state = read();
      const batch = findBatch(batchId, state);
      if (activeKind === 'sample' && batch.kind === 'files') fail('forbidden');
      const rows = inspectEntries(state, batch);
      const checkId = crypto.randomUUID();
      for (const [id, check] of inspections) if (check.batchId === batchId) inspections.delete(id);
      inspections.set(checkId, { batchId, rows });
      return {
        checkId,
        eligible: rows.filter((r) => r.undoState === 'eligible').length,
        held: rows.filter((r) => r.undoState === 'held').length,
        warnings: [...new Set(rows.filter((r) => r.undoState === 'eligible').flatMap((r) => r.warnings))],
      };
    },
    async undoCheckRows(id, offset, limit) {
      return page((inspections.get(id) ?? fail('stalePlan')).rows, offset, limit);
    },
    async undoBatch(batchId, checkId, operationId, scope, acknowledged) {
      read();
      if (corrupt !== null) fail('journalUnavailable');
      return operation(
        operationId,
        JSON.stringify(['undo', batchId, checkId, scope, [...acknowledged].sort()]),
        findBatch(batchId).kind,
        (state) => {
          const old = inspections.get(checkId);
          const batch = findBatch(batchId, state);
          const checked = inspectEntries(state, batch);
          if (old?.batchId !== batchId || JSON.stringify(old.rows) !== JSON.stringify(checked))
            fail('stalePlan');
          const eligible = checked.filter((r) => r.undoState === 'eligible');
          const held = checked.filter((r) => r.undoState === 'held');
          if (!eligible.length || (scope === 'all' && held.length)) fail('conflict');
          if (eligible.some((row) => row.warnings.some((warning) => !acknowledged.includes(warning))))
            fail('invalidInput');
          const files = new Map(state.disks[batch.kind].map((f) => [f.id, f]));
          const journal = new Map(batch.rows.map((r) => [r.entryId, r]));
          for (const row of eligible) {
            const file = files.get(row.fileId!) ?? fail('stalePlan');
            file.name = row.before;
            row.undoState = 'undone';
          }
          for (const row of checked) Object.assign(journal.get(row.entryId)!, row);
          batch.summary.undone += eligible.length;
          batch.summary.remaining -= eligible.length;
          batch.summary.state = batch.summary.remaining ? 'partial' : 'undone';
          return {
            kind: batch.kind,
            rows: [...eligible, ...held].map((row) => ({
              ...row,
              before: row.after!,
              after: row.before,
              status: row.undoState === 'undone' ? 'applied' : 'skipped',
            })),
            result: {
              operationId,
              batchId,
              outcome: held.length ? 'partial' : 'succeeded',
              applied: eligible.length,
              skipped: held.length,
              unchanged: 0,
              unresolved: 0,
            },
          };
        },
        () => inspections.get(checkId)?.rows ?? [],
      );
    },
    async listHistory() {
      return structuredClone(
        read()
          .history.filter((b) => b.kind === activeKind)
          .map((b) => b.summary),
      );
    },
    async historyRows(batchId, offset, limit) {
      const state = read();
      const rows = inspectEntries(state, findBatch(batchId, state));
      return { count: rows.length, rows: page(rows, offset, limit) };
    },
    async operationRows(id, offset, limit) {
      return page(findOperation(id).rows, offset, limit);
    },
    async operationStatus(id) {
      const progress = inFlight.get(id);
      if (progress) return { progress: { ...progress }, result: null };
      const op = findOperation(id);
      return structuredClone({ progress: op.progress, result: op.result });
    },
    async cancelCheck(id) {
      if (inFlight.get(id)?.phase !== 'checking') return false;
      cancelled.add(id);
      return true;
    },
    async recoverBatch(id) {
      const op = findOperation(id);
      const result = await transaction(
        (state) =>
          resolveRecovery(
            state,
            state.operations.find((o) => o.result.operationId === id) ?? fail('notFound'),
            false,
          ),
        op.kind === 'sample',
      );
      diskChanged(op.kind);
      return result;
    },
    async dismissRecovery(id) {
      const op = findOperation(id);
      await transaction(
        (state) =>
          resolveRecovery(
            state,
            state.operations.find((o) => o.result.operationId === id) ?? fail('notFound'),
            true,
          ),
        op.kind === 'sample',
      );
    },
    async resetJournal() {
      if (running.size) fail('busy');
      await transaction(() => undefined, false, true);
    },
    async listPresets() {
      const state = read();
      const defaults = builtInPresets().filter((preset) => !state.hiddenBuiltIns.includes(preset.id));
      return structuredClone([...defaults, ...state.presets]);
    },
    async savePreset(input) {
      return transaction((state) => {
        const name = input.name.trim();
        if (!name || !Array.isArray(input.rules)) fail('invalidInput');
        const builtIn = builtInPresets().some((p) => p.id === input.id);
        const id = builtIn || !input.id ? crypto.randomUUID() : input.id;
        if (state.presets.some((p) => p.id !== id && normalized(p.name) === normalized(name)))
          fail('conflict');
        const preset = { ...structuredClone(input), id, name, builtIn: false };
        state.presets = [...state.presets.filter((p) => p.id !== id), preset];
        return preset;
      });
    },
    async deletePreset(id) {
      return transaction((state) => {
        if (builtInPresets().some((p) => p.id === id)) {
          if (!state.hiddenBuiltIns.includes(id)) state.hiddenBuiltIns.push(id);
          return;
        }
        if (!state.presets.some((p) => p.id === id)) fail('notFound');
        state.presets = state.presets.filter((p) => p.id !== id);
      });
    },
    async restoreDefaultPresets() {
      return transaction((state) => {
        state.hiddenBuiltIns = [];
        return [...builtInPresets(), ...state.presets];
      });
    },
    async getSettings() {
      return structuredClone(read().settings);
    },
    async saveSettings(settings) {
      if (!validSettings(settings)) fail('invalidInput');
      return transaction((state) => (state.settings = structuredClone(settings)));
    },
    async onIntake(cb) {
      intakeListeners.add(cb);
      window.addEventListener('dragover', dragOver);
      window.addEventListener('drop', dropped);
      return () => {
        intakeListeners.delete(cb);
        if (!intakeListeners.size) {
          window.removeEventListener('dragover', dragOver);
          window.removeEventListener('drop', dropped);
        }
      };
    },
    async onProgress(cb) {
      progressListeners.add(cb);
      return () => {
        progressListeners.delete(cb);
      };
    },
    async onSessionChanged(cb) {
      sessionListeners.add(cb);
      return () => {
        sessionListeners.delete(cb);
      };
    },
  };
}
