import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackendApi, isAppError } from '../../lib/api';
import { applyLanguage, initializeLanguage, t, translateAppError } from '../../lib/i18n';
import { builtInPresets } from '../mock/catalog';
import type {
  AppSettings,
  EntryResult,
  ExecutionResult,
  FileItem,
  FolderNode,
  PickKind,
  Preset,
  Progress,
  RenameBatchPlan,
  RenameRule,
  ScanResult,
  SessionOpenResult,
  SortOrder,
  UndoBatchRecord,
  UndoInspection,
  WarningKind,
} from '../../lib/types';

const defaults: AppSettings = {
  schemaVersion: 1,
  theme: 'system',
  language: 'system',
  includeSubfolders: false,
  conflictPolicy: 'autoResolve',
};
export async function readPages<T>(read: (offset: number, limit: number) => Promise<T[]>): Promise<T[]> {
  const result: T[] = [];
  for (;;) {
    const page = await read(result.length, 256);
    result.push(...page);
    if (page.length < 256) return result;
  }
}
export function applyTheme(theme: AppSettings['theme']) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
export const fold = (s: string) => s.normalize('NFC').toLowerCase();
type Session = SessionOpenResult & { kind: 'files' };
type Data = { session: Session; files: FileItem[]; folders: FolderNode[]; truncated: boolean };
type Confirmation = { title: string; detail?: string; accept: string; date?: string; secondary?: string; text?: boolean };
type ConfirmState = Confirmation & { finish: (answer: string | null) => void };
export type HistoryView = {
  record: UndoBatchRecord;
  rows: EntryResult[];
  check: UndoInspection | null;
  checks: EntryResult[];
};
type BannerState = { result: ExecutionResult; undo: boolean; modified: boolean; rows: EntryResult[] };
const corruptJournal = '__journal_corrupt__';
const errorMessage = (err: unknown) =>
  isAppError(err) ? translateAppError(err) : t('입력값이 올바르지 않습니다.');
function scanMessage(scan: ScanResult): string | null {
  const parts = scan.truncated ? [t('최대 10,000개까지만 불러왔습니다')] : [];
  if (scan.notices.length) {
    const labels = {
      depth: t('하위 폴더 깊이 제한'), limit: t('파일 수 제한'), reparse: t('연결된 폴더 또는 파일'),
      unreadable: t('읽을 수 없는 항목'), unsupported: t('지원하지 않는 드라이브'),
    };
    const counts = new Map<string, number>();
    for (const { reason } of scan.notices) counts.set(labels[reason], (counts.get(labels[reason]) ?? 0) + 1);
    parts.push(t('건너뛴 항목 {0}개', scan.notices.length) + ' (' +
      Array.from(counts, ([label, count]) => label + ' ' + count).join(', ') + ')');
  }
  return parts.length ? parts.join(' · ') : null;
}
const problemRow = (row: EntryResult) =>
  row.status === 'unresolved' || row.status === 'skipped' || row.undoState === 'held' || row.reason !== null;
let languageInit: Promise<void> | undefined;

export function useRenamerStore() {
  const api = getBackendApi();
  const [settings, setSettings] = useState(defaults);
  const [data, setData] = useState<Data | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [history, setHistory] = useState<UndoBatchRecord[]>([]);
  const [rules, setRules] = useState<RenameRule[]>([]);
  const [presetId, setPresetId] = useState('');
  const [paused, setPaused] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [folder, setFolder] = useState('');
  const [keyword, setKeyword] = useState('');
  const [extension, setExtension] = useState('');
  const [sort, setSort] = useState<SortOrder>({ by: 'name', direction: 'asc' });
  const [manual, setManual] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [operationActive, setOperationActive] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [historyView, setHistoryView] = useState<HistoryView | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [recovery, setRecovery] = useState<string[]>([]);
  const [recoveryDetails, setRecoveryDetails] = useState<{
    id: string; rows: EntryResult[]; canDismiss: boolean;
  } | null>(null);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const [shownPlanId, setShownPlanId] = useState('');
  const drainIntakes = useRef<() => void>(() => {});
  const busyRef = useRef(false);
  const activeOp = useRef('');
  const changedRevision = useRef(new Map<string, number>());
  const currentSession = useRef<Session | null>(null);
  const loadSerial = useRef(0);
  const historySerial = useRef(0);
  const ruleVersion = useRef(0);
  const versionsAtRun = useRef(new Map<string, number>());
  const settingsRef = useRef(settings);
  const alive = useRef(true);
  const report = useCallback((err: unknown) => {
    if (alive.current) setError(errorMessage(err));
  }, []);
  const notify = useCallback((err: unknown, source?: string) => {
    const message = source ? source + ' · ' + errorMessage(err) : errorMessage(err);
    if (alive.current) setNotice((old) => old?.split('\n').includes(message)
      ? old
      : [old, message].filter(Boolean).join('\n'));
  }, []);
  function ask(options: Confirmation): Promise<string | null> {
    return new Promise((resolve) =>
      setConfirm({
        ...options,
        finish: (value) => {
          setConfirm(null);
          resolve(value);
        },
      }),
    );
  }
  const guarded = async (task: () => Promise<void>) => {
    if (busyRef.current || !currentSession.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await task();
    } catch (e) {
      if (isAppError(e) && e.code === 'journalUnavailable') {
        setRecovery((ids) => [...new Set([corruptJournal, ...ids])]);
      } else {
        report(e);
        if (isAppError(e) && e.code === 'recoveryRequired' && currentSession.current) {
          try {
            const opened = await api.openSession(currentSession.current.kind);
            setRecovery(opened.recoveryIds);
          } catch (err) {
            notify(err);
          }
        }
      }
    } finally {
      await flushRevision().catch(report);
      busyRef.current = false;
      setBusy(false);
      activeOp.current = '';
      setOperationActive(false);
      setCancelRequested(false);
      setProgress(null);
      drainIntakes.current();
    }
  };
  const load = useCallback(
    async (session: Session, truncated?: boolean) => {
      const serial = ++loadSerial.current;
      currentSession.current = session;
      const recursive = settingsRef.current.includeSubfolders;
      async function listFolders() {
        const folders: FolderNode[] = [];
        const visit = async (parentId: string | null): Promise<void> => {
          const children = await readPages((o, l) => api.listFolders(session.sessionId, session.revision, parentId, o, l));
          for (const child of children) {
            if (serial !== loadSerial.current || !alive.current) return;
            folders.push(child);
            if (recursive) await visit(child.id);
          }
        };
        await visit(null);
        return folders;
      }
      const [files, folders] = await Promise.all([
        readPages((o, l) => api.listFiles(session.sessionId, session.revision, o, l)),
        listFolders(),
      ]);
      if (serial !== loadSerial.current || !alive.current) return;
      setFolder((selected) => selected && !folders.some((node) => node.id === selected) ? '' : selected);
      setData((old) => ({
        session,
        files,
        folders,
        truncated:
          truncated ??
          (folders.some((f) => f.truncated) ||
            (old?.session.sessionId === session.sessionId && old.truncated)),
      }));
    },
    [api],
  );
  async function flushRevision() {
    let session = currentSession.current;
    while (session && alive.current) {
      const revision = changedRevision.current.get(session.sessionId);
      changedRevision.current.delete(session.sessionId);
      if (revision === undefined || revision <= session.revision) return;
      await load({ ...session, revision });
      session = currentSession.current;
    }
  }
  async function readHistory(session: Session) {
    try {
      const batches = await api.listHistory();
      if (alive.current && currentSession.current?.sessionId === session.sessionId) setHistory(batches);
    } catch (e) {
      notify(e, t('작업 기록'));
    }
  }
  const activate = async (session: Session, truncated?: boolean) => {
    if (currentSession.current?.sessionId !== session.sessionId) {
      historySerial.current++;
      setError(null);
      setHistory([]);
      setHistoryView(null);
      setHistoryOpen(false);
      setBanner(null);
      setExcluded(new Set());
      setFolder('');
      setManual([]);
      setKeyword('');
      setExtension('');
    }
    setRecovery(session.recoveryIds);
    await Promise.all([load(session, truncated), readHistory(session)]);
  };
  const ingest = async (intake: string) => {
    const session = { ...(await api.openSession('files')), kind: 'files' as const };
    const scan = await api.scanPaths(session.sessionId, intake, settingsRef.current.includeSubfolders);
    setNotice(scanMessage(scan));
    await activate({ ...session, revision: scan.revision }, scan.truncated);
  };
  useEffect(() => {
    alive.current = true;
    let stopped = false;
    const unlisten: (() => void)[] = [];
    let initialized = false;
    const seen = new Set<string>();
    const waiting: string[] = [];
    function drain() {
      if (stopped || !initialized || busyRef.current || !waiting.length) return;
      const id = waiting.shift()!;
      void guarded(async () => {
        try {
          await ingest(id);
        } catch (e) {
          seen.delete(id);
          throw e;
        }
      });
    }
    drainIntakes.current = drain;
    function receive(id: string) {
      if (seen.has(id) || stopped) return;
      seen.add(id);
      waiting.push(id);
      drain();
    }
    async function init() {
      await (languageInit ??= initializeLanguage());
      const [prefsRead, presetsRead] = await Promise.allSettled([api.getSettings(), api.listPresets()]);
      if (stopped) return;
      const prefs = prefsRead.status === 'fulfilled' ? prefsRead.value : defaults;
      setSettings(prefs);
      settingsRef.current = prefs;
      applyLanguage(prefs.language);
      applyTheme(prefs.theme);
      if (prefsRead.status === 'rejected') notify(prefsRead.reason, t('환경설정'));
      if (presetsRead.status === 'rejected') notify(presetsRead.reason, t('프리셋'));
      const catalog = presetsRead.status === 'fulfilled' ? presetsRead.value : builtInPresets();
      setPresets(catalog);
      const first = catalog.find((p) => p.id === 'P01') ?? catalog[0];
      if (first) {
        setRules(first.rules);
        setPresetId(first.id);
        setSort(first.sort);
      }
      const listeners = [
        api.onIntake?.(receive),
        api.onProgress?.((p) => {
          if (!stopped && activeOp.current === p.operationId)
            setProgress((old) => (old && old.seq >= p.seq ? old : p));
        }),
        api.onSessionChanged?.((p) => {
          const s = currentSession.current;
          if (stopped || s?.sessionId !== p.sessionId || p.revision <= s.revision) return;
          changedRevision.current.set(p.sessionId, Math.max(changedRevision.current.get(p.sessionId) ?? 0, p.revision));
          if (!busyRef.current) void flushRevision().catch((err) => {
            if (currentSession.current?.revision === p.revision) report(err);
          });
        }),
      ];
      await Promise.all(
        listeners.map(async (listener) => {
          const off = await listener;
          if (off) {
            if (stopped) off();
            else unlisten.push(off);
          }
        }),
      );
      if (stopped) return;
      const files = await api.openSession('files');
      for (const id of await api.pendingIntakes(files.sessionId)) receive(id);
      if (stopped) return;
      await activate({ ...files, kind: 'files' });
      initialized = true;
      drain();
    }
    void init().catch(report);
    return () => {
      stopped = true;
      alive.current = false;
      loadSerial.current++;
      drainIntakes.current = () => {};
      unlisten.forEach((off) => off());
    };
  }, [api, load, report]);
  async function refresh() {
    const s = currentSession.current;
    if (s) {
      const scan = await api.rescanSession(s.sessionId, settingsRef.current.includeSubfolders);
      setNotice(scanMessage(scan));
      await load({ ...s, revision: scan.revision }, scan.truncated);
      await readHistory(s);
    }
  }
  // execute, undo and recovery have already refreshed the native catalog.
  async function reloadAfterOperation() {
    const s = currentSession.current;
    if (!s) return;
    const opened = await api.openSession(s.kind);
    await Promise.all([load({ ...opened, kind: s.kind }), readHistory(s)]);
  }
  const recoveryId = recovery.find((id) => id !== corruptJournal);
  useEffect(() => {
    let active = true;
    if (recoveryId && !recovery.includes(corruptJournal)) {
      void Promise.allSettled([
        readPages((o, l) => api.operationRows(recoveryId, o, l)),
        api.operationStatus(recoveryId),
      ]).then(([entries, status]) => {
        if (!active) return;
        if (entries.status === 'rejected') report(entries.reason);
        const rows = entries.status === 'fulfilled' ? entries.value : [];
        const blocked = rows.filter((row) => row.status === 'unresolved' || row.undoState === 'held');
        // A recovered companion can have status "skipped" with the original failure reason.
        const pending = blocked.length ? blocked : rows.filter((row) =>
          row.reason !== 'rollback' && row.reason !== 'cancelled' && row.undoState !== 'undone');
        // An interrupted intent has no result until recovery has checked the disk.
        const canDismiss = status.status === 'fulfilled'
          ? status.value.result?.outcome === 'recoveryRequired'
          : blocked.some((row) => row.status === 'unresolved' && row.reason !== null);
        setRecoveryDetails({ id: recoveryId, rows: pending, canDismiss });
      });
    }
    return () => { active = false; };
  }, [api, recoveryId, recovery, recoveryRevision, report]);
  function beginOperation(id: string) {
    activeOp.current = id;
    setOperationActive(true);
    setCancelRequested(false);
    setProgress(null);
    setError(null);
    setBanner(null);
  }
  async function displayResult(result: ExecutionResult, undo: boolean, modified = false) {
    activeOp.current = '';
    setProgress(null);
    if (result.outcome === 'recoveryRequired')
      setRecovery((ids) => [...new Set([...ids, result.operationId])]);
    const banner = { result, undo, modified, rows: [] as EntryResult[] };
    setBanner(banner);
    if (result.outcome !== 'succeeded' || result.skipped || result.unresolved) {
      try {
        const rows = await readPages((o, l) => api.operationRows(result.operationId, o, l));
        setBanner((current) => current?.result.operationId === result.operationId
          ? { ...current, rows: rows.filter(problemRow) }
          : current);
      } catch (err) {
        notify(err);
      }
    }
  }
  const targets = useMemo(() => {
    const exts = new Set(
      extension
        .toLowerCase()
        .split(/[\s,;]+/)
        .map((e) => e.replace(/^\./, ''))
        .filter(Boolean),
    );
    const items = (data?.files ?? []).filter(
      (f) =>
        (!folder || f.folderIds.includes(folder)) &&
        fold(f.name).includes(fold(keyword)) &&
        (!exts.size || exts.has(f.name.split('.').pop()!.toLowerCase())),
    );
    const ranks = new Map(manual.map((id, i) => [id, i]));
    return items.sort((a, b) => {
      if (sort.by === 'manual') return (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity);
      const cmp =
        sort.by === 'name'
          ? a.name.localeCompare(b.name, undefined, { numeric: true })
          : sort.by === 'modified'
            ? (a.modifiedAtMs ?? 0) - (b.modifiedAtMs ?? 0)
            : Number(BigInt(a.sizeBytes) - BigInt(b.sizeBytes));
      return (sort.direction === 'desc' ? -cmp : cmp) || a.displayParent.localeCompare(b.displayParent);
    });
  }, [data, folder, extension, keyword, sort, manual]);
  const ids = useMemo(() => targets.filter((f) => !excluded.has(f.id)).map((f) => f.id), [targets, excluded]);
  const selected = useMemo(() => new Set(ids), [ids]);
  const [preview, setPreview] = useState<{ input: object; value: RenameBatchPlan } | null>(null);
  const [previewError, setPreviewError] = useState<{ input: object; message: string } | null>(null);
  const input = useMemo(
    () => ({ data, ids, rules, paused, policy: settings.conflictPolicy }),
    [data, ids, rules, paused, settings.conflictPolicy],
  );
  const plan = !operationActive && preview?.input === input ? preview.value : null;
  const serial = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const selectionCache = useRef<{ key: string; revision: number } | null>(null);
  useEffect(() => {
    const request = ++serial.current;
    if (!data) return;
    const timer = setTimeout(() => {
      queue.current = queue.current
        .then(async () => {
          if (request !== serial.current) return;
          const { sessionId, revision } = data.session;
          const key = JSON.stringify([sessionId, revision, ids]);
          if (selectionCache.current?.key !== key) {
            const result = await api.syncSelection(sessionId, revision, ids);
            selectionCache.current = { key, revision: result.selectionRevision };
          }
          if (request !== serial.current) return;
          const args = [
            sessionId,
            revision,
            selectionCache.current.revision,
            String(request),
            paused ? [] : rules,
            settings.conflictPolicy,
          ] as const;
          const value = await api.previewBatch(...args);
          if (request === serial.current && alive.current) {
            setPreview({ input, value });
            setPreviewError(null);
          }
        })
        .catch((e) => {
          if (request !== serial.current || !alive.current || currentSession.current?.revision !== data.session.revision) return;
          if (isAppError(e) && (
            (e.code === 'invalidRule' && e.params?.reason === 'emptyFind') ||
            (e.code === 'stalePlan' && busyRef.current)
          )) return;
          setPreviewError({ input, message: errorMessage(e) });
        });
    }, 50);
    return () => {
      clearTimeout(timer);
      serial.current++;
    };
  }, [input, api, report]);
  function editRules(next: RenameRule[]) {
    ruleVersion.current++;
    setRules(next);
    setDirty(true);
    setPresetId('');
  }
  const choosePreset = (preset: Preset) =>
    guarded(async () => {
      if (dirty) {
        const choice = await ask({
          title: t('직접 고친 규칙이 있습니다'),
          detail: t('프리셋을 불러오면 지금 규칙이 사라집니다.'),
          accept: t('바꾸기'),
          secondary: t('저장 후 바꾸기'),
        });
        if (!choice) return;
        if (choice === 'save') {
          const name = await ask({ title: t('내 프리셋 저장'), text: true, accept: t('저장') });
          if (!name || !(await persistPreset(name))) return;
        }
      }
      const next = structuredClone(preset.rules);
      for (const r of next)
        if (r.type === 'fixedDate') {
          const date = await ask({ title: t('날짜를 골라 주세요.'), date: r.date, accept: t('확인') });
          if (!date) return;
          r.date = date;
        }
      ruleVersion.current++;
      setRules(next);
      setSort(preset.sort);
      setDirty(false);
      setPaused(false);
      setPresetId(preset.id);
    });
  const pick = (kind: PickKind) =>
    guarded(async () => {
      const session = { ...(await api.openSession('files')), kind: 'files' as const };
      const id = await api.pickPaths(session.sessionId, kind);
      if (!id) return;
      const args = [session.sessionId, id, settings.includeSubfolders] as const;
      const scan = await (kind === 'folder' ? api.addFolders(...args) : api.scanPaths(...args));
      setNotice(scanMessage(scan));
      await activate({ ...session, revision: scan.revision }, scan.truncated);
    });
  const saveSettings = (patch: Partial<AppSettings>) =>
    guarded(async () => {
      const next = await api.saveSettings({ ...settingsRef.current, ...patch });
      setSettings(next);
      settingsRef.current = next;
      applyTheme(next.theme);
      applyLanguage(next.language);
      if (patch.includeSubfolders !== undefined) await refresh();
    });
  const removeFolder = (id: string) =>
    guarded(async () => {
      if (!data) return;
      const scan = await api.removeFolder(data.session.sessionId, id);
      setNotice(scanMessage(scan));
      if (id === folder) setFolder('');
      await load({ ...data.session, revision: scan.revision }, scan.truncated);
    });
  const execute = () =>
    guarded(async () => {
      if (
        !plan?.ready ||
        shownPlanId !== plan.planId ||
        paused ||
        !plan.totals.changed ||
        (settings.conflictPolicy === 'block' && plan.totals.blocked) ||
        recovery.length
      )
        return;
      const warnings = Object.keys(plan.warnings).filter(
        (k) => plan.warnings[k as WarningKind],
      ) as WarningKind[];
      const detail: string[] = [];
      if (warnings.includes('extensionChange')) {
        const examples = await api.previewRows(plan.planId, null, 'extensionChange', null, false, 0, 3);
        detail.push(
          t('확장자가 바뀌는 파일이 {0}개 있습니다', examples.count),
          ...examples.rows.map((r) => r.before + ' → ' + r.after),
        );
      }
      if (warnings.includes('legacyPathLength')) detail.push(t('전체 경로가 260자를 넘습니다'));
      if (data?.truncated) detail.push(t('처음 {0}개 파일만 실행 대상에 포함됩니다.', data.files.length));
      if (
        detail.length &&
        !(await ask({ title: t('이름 바꾸기'), detail: detail.join('\n'), accept: t('그래도 이름 바꾸기') }))
      )
        return;
      const op = crypto.randomUUID();
      beginOperation(op);
      let result: ExecutionResult;
      try {
        result = await api.executeBatch(plan.planId, op, Boolean(data?.truncated), warnings);
      } catch (err) {
        if (isAppError(err) && (err.code === 'conflict' || err.code === 'stalePlan')) {
          setPreview(null);
          setShownPlanId('');
          setError(t('목록이나 파일 상태가 바뀌었습니다. 미리보기를 다시 확인해 주세요.'));
          await refresh();
          return;
        }
        throw err;
      }
      if (result.applied && (result.outcome === 'succeeded' || result.outcome === 'partial')) {
        versionsAtRun.current.set(result.batchId, ruleVersion.current);
        setPaused(true);
        setDirty(false);
      }
      await displayResult(result, false);
      await reloadAfterOperation();
    });
  const showBatch = async (record: UndoBatchRecord) => {
    const serial = ++historySerial.current;
    setHistoryOpen(true);
    setHistoryView(null);
    try {
      const rows = await readPages(async (o, l) => (await api.historyRows(record.batchId, o, l)).rows);
      const check = record.remaining ? await api.inspectUndo(record.batchId) : null;
      const checks = check ? await readPages((o, l) => api.undoCheckRows(check.checkId, o, l)) : [];
      if (serial === historySerial.current) setHistoryView({ record, rows, check, checks });
    } catch (e) {
      report(e);
    }
  };
  const undo = (record?: UndoBatchRecord, partial = false) =>
    guarded(async () => {
      if (!record || !history.some((b) => b.batchId === record.batchId && b.remaining > 0)) return;
      const check = await api.inspectUndo(record.batchId);
      if (check.held && !partial) {
        await showBatch(record);
        return;
      }
      if (!check.eligible) return;
      const modified = check.warnings.includes('modifiedContent');
      if (
        modified &&
        !historyOpen &&
        !(await ask({
          title: t('내용이 수정되었습니다.'),
          detail: t('수정한 내용은 유지하고 이름만 복원합니다.'),
          accept: t('되돌리기'),
        }))
      )
        return;
      const op = crypto.randomUUID();
      beginOperation(op);
      const result = await api.undoBatch(
        record.batchId,
        check.checkId,
        op,
        partial ? 'eligible' : 'all',
        check.warnings,
      );
      await displayResult(result, true, modified);
      await reloadAfterOperation();
      setOperationActive(false);
      if ((result.outcome === 'succeeded' || result.outcome === 'partial') &&
          result.applied >= record.remaining && result.applied > 0) {
        const hasEdits =
          dirty ||
          (versionsAtRun.current.has(record.batchId) &&
            versionsAtRun.current.get(record.batchId) !== ruleVersion.current);
        if (
          !hasEdits ||
          (await ask({
            title: t('직접 고친 규칙이 있습니다'),
            detail: t('실행 당시 규칙을 복원할까요?'),
            accept: t('바꾸기'),
          }))
        ) {
          setRules(structuredClone(record.rulesSnapshot));
          setDirty(false);
          setPaused(false);
          setPresetId('');
        }
      }
      setHistoryOpen(false);
      setHistoryView(null);
    });
  async function persistPreset(name: string) {
    const value = name.trim();
    if (!value) return false;
    const existing = presets.find((p) => !p.builtIn && fold(p.name) === fold(value));
    if (existing && !(await ask({ title: t('같은 이름의 프리셋이 있습니다.'), accept: t('덮어쓰기') })))
      return false;
    const saved = await api.savePreset({
      id: existing?.id ?? crypto.randomUUID(),
      name: value,
      builtIn: false,
      sort,
      rules,
    });
    setPresets((current) => [...current.filter((p) => p.id !== saved.id), saved]);
    setPresetId(saved.id);
    setDirty(false);
    return true;
  }
  const savePreset = (name: string, onSaved: () => void) =>
    guarded(async () => {
      if (await persistPreset(name)) onSaved();
    });
  function toggle(id: string, shift = false, anchor?: string | null) {
    const start = targets.findIndex((f) => f.id === anchor),
      end = targets.findIndex((f) => f.id === id);
    const range =
      shift && start >= 0
        ? targets.slice(Math.min(start, end), Math.max(start, end) + 1).map((f) => f.id)
        : [id];
    setExcluded((prev) => {
      const next = new Set(prev);
      for (const k of range) {
        if (prev.has(id)) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }
  function moveFile(id: string, direction: number) {
    const order = targets.map((f) => f.id),
      i = order.indexOf(id),
      j = i + direction;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    setManual(order);
    setSort({ by: 'manual' });
  }
  return {
    api,
    data,
    settings,
    presets,
    history,
    rules,
    presetId,
    paused,
    dirty,
    folder,
    setFolder,
    keyword,
    setKeyword,
    extension,
    setExtension,
    sort,
    setSort,
    targets,
    selected,
    toggle,
    moveFile,
    selectAll: (on: boolean) =>
      setExcluded((prev) => {
        const next = new Set(prev);
        for (const f of targets) {
          if (on) next.delete(f.id);
          else next.add(f.id);
        }
        return next;
      }),
    plan,
    shownPlanId,
    setShownPlanId,
    busy,
    error: error ?? (previewError?.input === input ? previewError.message : null),
    setError: (message: string | null) => {
      setError(message);
      if (!message) setPreviewError(null);
    },
    notice,
    setNotice,
    report,
    banner,
    setBanner,
    confirm,
    progress,
    operationActive,
    canCancel: operationActive && Boolean(activeOp.current) && !cancelRequested && (!progress || progress.phase === 'checking'),
    cancel: async () => {
      const id = activeOp.current;
      if (!id || cancelRequested || (progress && progress.phase !== 'checking')) return;
      setCancelRequested(true);
      try {
        if (!(await api.cancelCheck(id)) && id === activeOp.current) setCancelRequested(false);
      } catch (err) {
        if (id === activeOp.current) setCancelRequested(false);
        report(err);
      }
    },
    recovery,
    recoveryRows: recoveryDetails && recoveryDetails.id === recoveryId ? recoveryDetails.rows : [],
    canDismissRecovery: recoveryDetails?.id === recoveryId && Boolean(recoveryDetails?.canDismiss),
    historyView,
    historyOpen,
    setHistoryOpen,
    showBatch,
    editRules,
    choosePreset,
    pick,
    saveSettings,
    rescan: () => guarded(refresh),
    removeFolder,
    execute,
    undo,
    savePreset,
    resume: () => setPaused(false),
    restoreDefaultPresets: () => guarded(async () => setPresets(await api.restoreDefaultPresets())),
    deletePreset: (id: string) =>
      guarded(async () => {
        await api.deletePreset(id);
        setPresets((current) => current.filter((preset) => preset.id !== id));
        if (presetId === id) setPresetId('');
        setPresets(await api.listPresets());
      }),
    recover: (id = recoveryId) =>
      guarded(async () => {
        if (!id || id === corruptJournal || !recovery.includes(id)) return;
        setOperationActive(true);
        const r = await api.recoverBatch(id);
        if (r.outcome !== 'recoveryRequired') setRecovery((v) => v.filter((x) => x !== id));
        else setRecoveryRevision((n) => n + 1);
        await reloadAfterOperation();
      }),
    dismissRecovery: (id: string) =>
      guarded(async () => {
        if (id === corruptJournal || !recovery.includes(id)) return;
        await api.dismissRecovery(id);
        setRecovery((v) => v.filter((x) => x !== id));
        setBanner(null);
        setError(null);
        await reloadAfterOperation();
      }),
    resetJournal: () =>
      guarded(async () => {
        if (!recovery.includes(corruptJournal)) return;
        await api.resetJournal();
        setRecovery((v) => v.filter((id) => id !== corruptJournal));
        setHistoryView(null);
        setBanner(null);
        setError(null);
        await reloadAfterOperation();
      }),
  };
}
export type RenamerStore = ReturnType<typeof useRenamerStore>;
