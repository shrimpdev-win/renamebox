import { beforeEach, describe, expect, it } from 'vitest';
import type { BackendApi } from '../../lib/api';
import type { ConflictPolicy, RenameRule } from '../../lib/types';
import { createMockBackend } from '../../lib/mockBackend';
import { freshSnapshot, snapshotKey, type Snapshot } from './sessionJournal';

const prefix: RenameRule = {
  id: 'insert',
  enabled: true,
  type: 'insert',
  position: 'front',
  index: 0,
  text: 'v1_',
};
const replaceName: RenameRule = { id: 'name', enabled: true, type: 'replaceAllName', text: 'Cover' };

async function prepare(
  api: BackendApi,
  rules: RenameRule[],
  ids?: string[],
  policy: ConflictPolicy = 'autoResolve',
) {
  const s = await api.openSession('sample');
  const files = await api.listFiles(s.sessionId, s.revision, 0, 256);
  const selected = await api.syncSelection(s.sessionId, s.revision, ids ?? files.map((f) => f.id));
  const plan = await api.previewVirtual(
    s.sessionId,
    s.revision,
    selected.selectionRevision,
    crypto.randomUUID(),
    rules,
    policy,
  );
  return { s, files, plan };
}

async function prepareFiles(api: BackendApi, rules: RenameRule[], count = 1) {
  const s = await api.openSession('files');
  const intake = await api.pickPaths(s.sessionId, 'folder');
  const scan = await api.addFolders(s.sessionId, intake!, false);
  const files = await api.listFiles(s.sessionId, scan.revision, 0, count);
  const selected = await api.syncSelection(
    s.sessionId,
    scan.revision,
    files.map((f) => f.id),
  );
  const plan = await api.previewBatch(
    s.sessionId,
    scan.revision,
    selected.selectionRevision,
    crypto.randomUUID(),
    rules,
    'autoResolve',
  );
  return { s: { ...s, revision: scan.revision }, files, plan };
}

describe('browser renamer backend', () => {
  beforeEach(() => localStorage.clear());

  it('opens 12 sample files, evaluates all 9 built-ins and persists preferences and custom presets', async () => {
    const api = createMockBackend();
    const presets = await api.listPresets();
    expect(presets.map((p) => p.id)).toEqual(Array.from({ length: 9 }, (_, i) => 'P0' + (i + 1)));
    for (const p of presets) {
      const { files, plan } = await prepare(api, p.rules);
      expect(files).toHaveLength(12);
      expect(plan.totals.changed).toBeGreaterThan(0);
      expect(plan.ready).toBe(true);
    }
    expect((await api.getSettings()).conflictPolicy).toBe('autoResolve');
    await api.saveSettings({ ...(await api.getSettings()), language: 'ja', includeSubfolders: true });
    const custom = await api.savePreset({ ...presets[0], name: 'Work' });
    expect(custom.id).not.toBe(presets[0].id);
    const next = createMockBackend();
    expect(await next.getSettings()).toMatchObject({ language: 'ja', includeSubfolders: true });
    expect((await next.listPresets()).at(-1)).toEqual(custom);
    await next.deletePreset(custom.id);
    expect(await api.listPresets()).toHaveLength(9);
  });

  it('persists hidden defaults across instances and restores only defaults, including on older snapshots', async () => {
    const api = createMockBackend();
    const defaults = await api.listPresets();
    const custom = await api.savePreset({ ...defaults[0], id: 'custom', name: 'My preset', builtIn: false });
    const removed = await api.savePreset({ ...custom, id: 'discarded', name: 'Discarded' });
    const old = JSON.parse(localStorage.getItem(snapshotKey)!);
    delete old.hiddenBuiltIns;
    localStorage.setItem(snapshotKey, JSON.stringify(old));
    expect(await api.listPresets()).toEqual([...defaults, custom, removed]);

    const other = createMockBackend();
    await Promise.all([api.deletePreset('P01'), other.deletePreset('P09')]);
    await other.deletePreset(removed.id);
    const reopened = createMockBackend();
    expect(await reopened.listPresets()).toEqual([...defaults.slice(1, -1), custom]);
    expect(await reopened.restoreDefaultPresets()).toEqual([...defaults, custom]);
    expect(await api.listPresets()).toEqual([...defaults, custom]);
    expect(await other.restoreDefaultPresets()).toEqual([...defaults, custom]);
  });

  it('adds two distinct mock folders, walks children on request and consumes intake tokens once', async () => {
    const api = createMockBackend();
    const { sessionId } = await api.openSession('files');
    const sample = await api.openSession('sample');
    const first = await api.pickPaths(sessionId, 'folder');
    expect(await api.pendingIntakes(sessionId)).toEqual([first]);
    await expect(api.scanPaths(sample.sessionId, first!, false)).rejects.toMatchObject({ code: 'forbidden' });
    const initial = await api.addFolders(sessionId, first!, false);
    expect(initial.count).toBe(3);
    expect(await api.addFolders(sessionId, first!, false)).toEqual(initial);
    const token = await api.pickPaths(sessionId, 'folder');
    const added = await api.addFolders(sessionId, token!, false);
    expect(added.count).toBe(6);
    const expanded = await api.rescanSession(sessionId, true);
    const roots = await api.listFolders(sessionId, expanded.revision, null, 0, 256);
    expect(roots.map((f) => f.fileCount)).toEqual([4, 4]);
    expect(await api.listFolders(sessionId, expanded.revision, roots[0].id, 0, 256)).toHaveLength(1);
    expect((await api.removeFolder(sessionId, roots[0].id)).count).toBe(4);
    expect(await api.pendingIntakes(sessionId)).toEqual([]);
  });

  it('keeps policy counts, NFC query, status and auto-fix filters consistent with selected files', async () => {
    const api = createMockBackend();
    const ids = ['sample-2', 'sample-3', 'sample-5'];
    const { plan } = await prepare(api, [replaceName], ids);
    expect(plan.totals).toMatchObject({ changed: 3, autoResolved: 1 });
    const auto = await api.previewRows(plan.planId, 'changed', null, 'cover', true, 0, 1);
    expect(auto.count).toBe(1);
    expect(auto.rows[0]).toMatchObject({
      after: 'Cover (2).PSD',
      autoResolved: [{ reason: 'duplicateTarget' }],
    });
    const matches = await api.previewRows(plan.planId, null, null, '표지'.normalize('NFD'), false, 1, 1);
    expect(matches.count).toBe(2);
    expect(matches.rows).toHaveLength(1);
    expect((await api.previewTrace(plan.planId, auto.rows[0].fileId)).at(-1)?.kind).toBe('autoResolve');
    const blocked = await prepare(api, [replaceName], ids, 'block');
    expect(blocked.plan.totals.blocked).toBe(2);
    await expect(api.executeBatch(blocked.plan.planId, 'blocked', false, [])).rejects.toMatchObject({
      code: 'conflict',
    });
    const skipped = await prepare(api, [replaceName], ids, 'skipErrors');
    const result = await api.executeBatch(skipped.plan.planId, 'skip', false, []);
    expect(result).toMatchObject({ outcome: 'partial', applied: 1, skipped: 2 });
    expect(
      (await api.historyRows(result.batchId, 0, 256)).rows.filter((r) => r.status === 'skipped'),
    ).toHaveLength(2);
  });

  it('turns a browser file drop into a files-session intake without accessing the contents', async () => {
    const api = createMockBackend();
    const opened = await api.openSession('files');
    let receive!: (token: string) => void;
    const intake = new Promise<string>((resolve) => {
      receive = resolve;
    });
    const off = await api.onIntake!(receive);
    try {
      const file = new File(['document'], 'receipt.pdf', { lastModified: 42 });
      const event = new Event('drop', { cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { files: [file], items: [], types: ['Files'] } });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      const scan = await api.scanPaths(opened.sessionId, await intake, false);
      const files = await api.listFiles(opened.sessionId, scan.revision, 0, 256);
      expect(files).toMatchObject([
        { name: 'receipt.pdf', sizeBytes: '8', modifiedAtMs: 42, exifState: 'missing' },
      ]);
      const [parent] = await api.listFolders(opened.sessionId, scan.revision, null, 0, 256);
      expect((await api.removeFolder(opened.sessionId, parent.id)).count).toBe(0);
    } finally {
      off();
    }
  });

  it('retains an immutable plan, enforces warnings and replays identical requests after restart', async () => {
    const api = createMockBackend();
    const rules: RenameRule[] = [{ id: 'ext', enabled: true, type: 'extensionSet', value: 'bak' }];
    const { plan, s } = await prepareFiles(api, rules);
    rules.length = 0;
    await expect(api.executeBatch(plan.planId, 'run', false, [])).rejects.toMatchObject({
      code: 'invalidInput',
    });
    const done = await api.executeBatch(plan.planId, 'run', false, ['extensionChange']);
    expect((await api.listHistory())[0].rulesSnapshot[0].type).toBe('extensionSet');
    await expect(api.listFiles(s.sessionId, s.revision, 0, 1)).rejects.toMatchObject({ code: 'stalePlan' });
    const next = createMockBackend();
    expect(await next.executeBatch(plan.planId, 'run', false, ['extensionChange'])).toEqual(done);
    await expect(next.executeBatch(plan.planId, 'run', true, ['extensionChange'])).rejects.toMatchObject({
      code: 'invalidInput',
    });
    const check = await next.inspectUndo(done.batchId);
    const undo = await next.undoBatch(done.batchId, check.checkId, 'undo', 'all', []);
    expect(undo).toMatchObject({ applied: 1, skipped: 0 });
    expect((await api.listHistory())[0]).toMatchObject({ state: 'undone', remaining: 0, undone: 1 });
    expect((await api.operationStatus('undo')).result).toEqual(undo);
  });

  it('restores the current replacement-save file, preserves an external occupant and offers partial Undo', async () => {
    const api = createMockBackend();
    const { plan, files } = await prepareFiles(api, [prefix], 2);
    const result = await api.executeBatch(plan.planId, 'run', false, []);
    const state: Snapshot = JSON.parse(localStorage.getItem(snapshotKey)!);
    const first = state.disks.files.find((f) => f.id === files[0].id)!;
    first.id = 'new-file-id';
    first.sizeBytes = '9000';
    const second = state.disks.files.find((f) => f.id === files[1].id)!;
    state.disks.files.push({ ...second, id: 'external', name: second.name.slice(3) });
    localStorage.setItem(snapshotKey, JSON.stringify(state));
    const check = await api.inspectUndo(result.batchId);
    expect(check).toMatchObject({ eligible: 1, held: 1, warnings: ['modifiedContent'] });
    const rows = await api.undoCheckRows(check.checkId, 0, 256);
    expect(rows.map((r) => r.reason)).toEqual([null, 'targetOccupied']);
    await expect(api.undoBatch(result.batchId, check.checkId, 'all', 'all', [])).rejects.toMatchObject({
      code: 'conflict',
    });
    const done = await api.undoBatch(result.batchId, check.checkId, 'partial', 'eligible', [
      'modifiedContent',
    ]);
    expect(done).toMatchObject({ applied: 1, skipped: 1, outcome: 'partial' });
    const saved: Snapshot = JSON.parse(localStorage.getItem(snapshotKey)!);
    expect(saved.disks.files.find((f) => f.id === 'new-file-id')).toMatchObject({
      name: files[0].name,
      sizeBytes: '9000',
    });
    expect(saved.disks.files.find((f) => f.id === 'external')?.name).toBe(files[1].name);
    expect((await api.listHistory())[0]).toMatchObject({ remaining: 1, undone: 1 });
  });

  it('rejects stale approved previews and failed journal writes without committing partial state', async () => {
    let rejectSave = false;
    const api = createMockBackend({
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => {
        if (rejectSave) throw Error('full');
        localStorage.setItem(key, value);
      },
    });
    const { plan } = await prepareFiles(api, [prefix]);
    rejectSave = true;
    await expect(api.executeBatch(plan.planId, 'run', false, [])).rejects.toMatchObject({
      code: 'journalUnavailable',
    });
    expect(await api.listHistory()).toHaveLength(0);
    rejectSave = false;
    await api.saveSettings(await api.getSettings());
    const state: Snapshot = JSON.parse(localStorage.getItem(snapshotKey)!);
    state.disks.files[0].name = 'external.pdf';
    localStorage.setItem(snapshotKey, JSON.stringify(state));
    await expect(api.executeBatch(plan.planId, 'run', false, [])).rejects.toMatchObject({
      code: 'stalePlan',
    });
    expect(await api.listHistory()).toHaveLength(0);
  });

  it('isolates sample history from the file journal and discards sample edits on restart', async () => {
    const api = createMockBackend();
    const { plan } = await prepare(api, [prefix], ['sample-1']);
    await api.executeBatch(plan.planId, 'sample-run', false, []);
    expect(localStorage.getItem(snapshotKey)).toBeNull();
    const real = await prepareFiles(api, [prefix]);
    expect(await api.listHistory()).toHaveLength(0);
    await api.executeBatch(real.plan.planId, 'file-run', false, []);
    expect((await api.listHistory()).map((b) => b.batchId)).toEqual(['file-run']);
    await api.openSession('sample');
    expect((await api.listHistory()).map((b) => b.batchId)).toEqual(['sample-run']);
    await expect(api.inspectUndo('file-run')).rejects.toMatchObject({ code: 'forbidden' });
    const next = createMockBackend();
    const clean = await next.openSession('sample');
    expect(await next.listHistory()).toEqual([]);
    expect((await next.listFiles(clean.sessionId, clean.revision, 0, 1))[0].name).toBe('영수증.pdf');
    await next.openSession('files');
    expect((await next.listHistory()).map((b) => b.batchId)).toEqual(['file-run']);
  });

  it('retains 50 completed batches and requires newer operations on the same file to be undone first', async () => {
    const api = createMockBackend();
    for (let i = 0; i < 51; i++) {
      const { plan } = await prepare(api, [prefix], ['sample-1']);
      await api.executeBatch(plan.planId, 'run-' + i, false, []);
    }
    const history = await api.listHistory();
    expect(history).toHaveLength(50);
    expect(history.at(-1)?.batchId).toBe('run-1');
    expect(await api.inspectUndo('run-49')).toMatchObject({ eligible: 0, held: 1 });
    const last = await api.inspectUndo('run-50');
    await api.undoBatch('run-50', last.checkId, 'undo-last', 'all', []);
    expect(await api.inspectUndo('run-49')).toMatchObject({ eligible: 1, held: 0 });
  });

  it('restores edited contents by name, keeps missing rows visible, and dismisses without touching disk', async () => {
    const api = createMockBackend();
    const { plan, files } = await prepareFiles(api, [prefix], 2);
    await api.executeBatch(plan.planId, 'interrupted', false, []);
    const snapshot: Snapshot = JSON.parse(localStorage.getItem(snapshotKey)!);
    const batch = snapshot.history[0];
    const op = snapshot.operations[0];
    op.result.outcome = 'recoveryRequired';
    batch.summary.state = 'recoveryRequired';
    for (const row of op.rows) row.status = 'unresolved';
    const edited = snapshot.disks.files.find((f) => f.id === files[0].id)!;
    edited.sizeBytes = '50123';
    edited.modifiedAtMs = 20;
    snapshot.disks.files = snapshot.disks.files.filter((f) => f.id !== files[1].id);
    localStorage.setItem(snapshotKey, JSON.stringify(snapshot));
    const restarted = createMockBackend();
    expect((await restarted.openSession('files')).recoveryIds).toEqual(['interrupted']);
    const pendingPlan = await prepareFiles(restarted, [prefix]);
    await expect(restarted.executeBatch(pendingPlan.plan.planId, 'later', false, [])).rejects.toMatchObject({
      code: 'recoveryRequired',
    });
    expect(await restarted.recoverBatch('interrupted')).toMatchObject({
      outcome: 'recoveryRequired',
      unresolved: 1,
    });
    const details = await restarted.operationRows('interrupted', 0, 10);
    expect(details[0]).toMatchObject({ before: files[0].name, warnings: ['modifiedContent'] });
    expect(details[1]).toMatchObject({
      before: files[1].name,
      displayParent: files[1].displayParent,
      reason: 'sourceMissing',
    });
    const recovered: Snapshot = JSON.parse(localStorage.getItem(snapshotKey)!);
    expect(recovered.disks.files.find((f) => f.id === files[0].id)).toMatchObject({
      name: files[0].name,
      sizeBytes: '50123',
    });
    await restarted.dismissRecovery('interrupted');
    await restarted.dismissRecovery('interrupted');
    const next = createMockBackend();
    expect((await next.openSession('files')).recoveryIds).toEqual([]);
    expect((await next.operationStatus('interrupted')).result).toMatchObject({
      outcome: 'partial',
      unresolved: 1,
    });
    expect((await next.operationRows('interrupted', 0, 10))[1].reason).toBe('sourceMissing');
    expect((JSON.parse(localStorage.getItem(snapshotKey)!) as Snapshot).disks.files).toEqual(
      recovered.disks.files,
    );
    const resumed = await prepareFiles(next, [prefix]);
    expect((await next.executeBatch(resumed.plan.planId, 'later', false, [])).outcome).toBe('succeeded');
  });

  it('opens a corrupt journal for browsing, backs it up once and resets only on explicit request', async () => {
    const broken = '{history: broken';
    localStorage.setItem(snapshotKey, broken);
    const api = createMockBackend();
    expect((await api.openSession('sample')).recoveryIds).toEqual(['__journal_corrupt__']);
    const { s, plan } = await prepareFiles(api, [prefix]);
    expect(s.recoveryIds).toEqual(['__journal_corrupt__']);
    expect((await api.listFiles(s.sessionId, s.revision, 0, 1)).length).toBe(1);
    expect(localStorage.getItem(snapshotKey)).toBe(broken);
    expect(localStorage.getItem(snapshotKey + '.corrupt')).toBe(broken);
    await expect(api.executeBatch(plan.planId, 'retry', false, [])).rejects.toMatchObject({
      code: 'journalUnavailable',
    });
    await expect(api.undoBatch('removed', 'check', 'undo', 'all', [])).rejects.toMatchObject({
      code: 'journalUnavailable',
    });
    await api.resetJournal();
    expect((await api.openSession('files')).recoveryIds).toEqual([]);
    expect((await api.executeBatch(plan.planId, 'retry', false, [])).outcome).toBe('succeeded');
    const healthy = localStorage.getItem(snapshotKey);
    await api.resetJournal();
    expect(localStorage.getItem(snapshotKey)).toBe(healthy);
    expect((await api.listHistory()).map((b) => b.batchId)).toEqual(['retry']);
    expect(localStorage.length).toBe(2);
  });

  it('retains the only damaged copy if storage cannot make a backup and permits a later retry', async () => {
    localStorage.setItem(snapshotKey, 'broken');
    let full = true;
    const api = createMockBackend({
      getItem: (key) => localStorage.getItem(key),
      setItem(key, value) {
        if (full && key !== snapshotKey) throw Error('full');
        localStorage.setItem(key, value);
      },
    });
    expect((await api.openSession('files')).recoveryIds).toEqual(['__journal_corrupt__']);
    await expect(api.resetJournal()).rejects.toMatchObject({ code: 'journalUnavailable' });
    expect(localStorage.getItem(snapshotKey)).toBe('broken');
    full = false;
    await api.resetJournal();
    expect(localStorage.getItem(snapshotKey + '.corrupt')).toBe('broken');
  });

  it('isolates malformed preferences from session files and preserves the original settings and preset bytes', async () => {
    const api = createMockBackend();
    const { plan } = await prepareFiles(api, [prefix]);
    await api.executeBatch(plan.planId, 'keep-me', false, []);
    const state = JSON.parse(localStorage.getItem(snapshotKey)!);
    state.presets = {};
    state.settings = { theme: 'invalid', language: 'ja', includeSubfolders: true };
    const raw = JSON.stringify(state);
    localStorage.setItem(snapshotKey, raw);
    const next = createMockBackend();
    expect((await next.openSession('files')).recoveryIds).toEqual([]);
    expect((await next.listPresets()).length).toBe(9);
    expect(await next.getSettings()).toMatchObject({
      language: 'ja',
      includeSubfolders: true,
      theme: 'system',
    });
    expect((await next.listHistory())[0].batchId).toBe('keep-me');
    expect(localStorage.getItem(snapshotKey + '.corrupt')).toBe(raw);
  });

  it('cancels during checking, records the selected row, and leaves names and Undo history unchanged', async () => {
    const api = createMockBackend();
    const { plan, files } = await prepareFiles(api, [prefix]);
    const task = api.executeBatch(plan.planId, 'check', false, []);
    expect((await api.operationStatus('check')).progress.phase).toBe('checking');
    expect(await api.cancelCheck('check')).toBe(true);
    expect(await task).toMatchObject({ outcome: 'cancelled', applied: 0, skipped: 1 });
    expect((await api.operationRows('check', 0, 10))[0]).toMatchObject({
      before: files[0].name,
      reason: 'cancelled',
    });
    expect(await api.listHistory()).toEqual([]);
    expect(await api.cancelCheck('check')).toBe(false);
    expect(await api.executeBatch(plan.planId, 'check', false, [])).toMatchObject({ outcome: 'cancelled' });
  });

  it.each([true, false])('gives the inline empty-search reason for regex = %s', async (regex) => {
    await expect(
      prepare(createMockBackend(), [
        {
          type: 'replace',
          id: 'search',
          enabled: true,
          find: '',
          replacement: '',
          regex,
          caseSensitive: false,
          match: 'all',
        },
      ]),
    ).rejects.toMatchObject({
      code: 'invalidRule',
      ruleId: 'search',
      params: { reason: 'emptyFind' },
    });
  });

  it('reports canonically identical source names independently and permits unrelated renames', async () => {
    const snapshot = freshSnapshot();
    snapshot.disks.files[1].name = snapshot.disks.files[0].name.normalize('NFD');
    localStorage.setItem(snapshotKey, JSON.stringify(snapshot));
    const api = createMockBackend();
    const { plan } = await prepareFiles(api, [prefix], 3);
    const rows = await api.previewRows(plan.planId, 'blocked', null, null, false, 0, 10);
    expect(rows.rows.map((r) => r.conflicts)).toEqual([['unsupportedEntry'], ['unsupportedEntry']]);
    expect(await api.executeBatch(plan.planId, 'safe-only', false, [])).toMatchObject({
      applied: 1,
      skipped: 2,
    });
  });

  it('holds Undo when an equivalent second source appears after execution', async () => {
    const api = createMockBackend();
    const { plan, files } = await prepareFiles(api, [prefix]);
    await api.executeBatch(plan.planId, 'renamed', false, []);
    const snapshot: Snapshot = JSON.parse(localStorage.getItem(snapshotKey)!);
    const renamed = snapshot.disks.files.find((file) => file.id === files[0].id)!;
    snapshot.disks.files.push({ ...renamed, id: 'external', name: renamed.name.normalize('NFD') });
    localStorage.setItem(snapshotKey, JSON.stringify(snapshot));
    const check = await api.inspectUndo('renamed');
    expect(check).toMatchObject({ eligible: 0, held: 1 });
    expect((await api.undoCheckRows(check.checkId, 0, 1))[0].reason).toBe('duplicateTarget');
    await expect(
      api.undoBatch('renamed', check.checkId, 'ambiguous-undo', 'eligible', []),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect((JSON.parse(localStorage.getItem(snapshotKey)!) as Snapshot).disks).toEqual(snapshot.disks);
  });

  it('keeps readable siblings when a dropped directory rejects access', async () => {
    const api = createMockBackend();
    const opened = await api.openSession('files');
    let off!: () => void;
    const intake = new Promise<string>((resolve) => {
      void api.onIntake!(resolve).then((unlisten) => {
        off = unlisten;
      });
    });
    await Promise.resolve();
    try {
      const good = {
        name: 'ok.txt',
        isFile: true,
        file: (ok: (f: File) => void) => ok(new File([], 'ok.txt')),
      };
      const blocked = {
        name: 'locked',
        isDirectory: true,
        createReader: () => ({ readEntries: (_: unknown, reject: () => void) => reject() }),
      };
      const event = new Event('drop', { cancelable: true });
      Object.defineProperty(event, 'dataTransfer', {
        value: {
          types: ['Files'],
          files: [],
          items: [good, blocked].map((entry) => ({ webkitGetAsEntry: () => entry })),
        },
      });
      window.dispatchEvent(event);
      const scan = await api.scanPaths(opened.sessionId, await intake, true);
      expect(scan.count).toBe(1);
      expect(scan.notices).toEqual([{ displayPath: 'Browser\\locked', reason: 'unreadable' }]);
      expect((await api.listFiles(opened.sessionId, scan.revision, 0, 1))[0].name).toBe('ok.txt');
    } finally {
      off();
    }
  });

  it('counts at most 10,000 selected files in the tree and reports which roots were truncated', async () => {
    const snapshot = freshSnapshot();
    const file = snapshot.disks.files[3];
    snapshot.disks.files = Array.from({ length: 10001 }, (_, index) => ({
      ...file,
      id: 'large-' + index,
      name: index + '.txt',
    }));
    const memory = new Map([[snapshotKey, JSON.stringify(snapshot)]]);
    const api = createMockBackend({
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => {
        memory.set(key, value);
      },
    });
    const { sessionId } = await api.openSession('files');
    const token = await api.pickPaths(sessionId, 'folder');
    const scan = await api.addFolders(sessionId, token!, true);
    expect(scan).toMatchObject({ count: 10000, truncated: true, notices: [{ reason: 'limit' }] });
    const [root] = await api.listFolders(sessionId, scan.revision, null, 0, 1);
    const [child] = await api.listFolders(sessionId, scan.revision, root.id, 0, 1);
    expect(root).toMatchObject({ fileCount: 10000, truncated: true });
    expect(child).toMatchObject({ fileCount: 10000, truncated: true, parentId: root.id });
    expect(scan.rootsTruncated).toContain(root.id);
    expect(await api.listFiles(sessionId, scan.revision, 9999, 2)).toHaveLength(1);
  });
});
