import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Banner, Button, DiffText, Icon, Select, StatusBadge, TextInput, VirtualTable } from '../../ui';
import { t } from '../../lib/i18n';
import type { ConflictKind, PreviewRow, TraceStep, WarningKind } from '../../lib/types';
import type { RenamerStore } from '../store/useRenamerStore';
import { type ViewFilter } from './CommandToolbar';
import { ruleLabel } from './ruleFields';
import { OperationFeedback, RecoveryPanel } from './OperationFeedback';

const reasons: Record<ConflictKind, string> = {
  emptyName: '이름이 비었습니다',
  invalidCharacter: '금지 문자',
  reservedName: '예약어',
  trailingDotOrSpace: '이름이 점이나 공백으로 끝납니다',
  componentTooLong: '이름이 255자를 넘습니다',
  pathTooLong: '전체 경로가 260자를 넘습니다',
  duplicateTarget: '중복',
  targetOccupied: '이미 있음',
  sourceMissing: '파일을 찾을 수 없습니다',
  sourceChanged: '앱 밖에서 이름이 바뀌었습니다',
  locked: '다른 프로그램이 파일을 쓰고 있습니다',
  accessDenied: '허용되지 않은 경로이거나 폴더 접근 권한이 없습니다.',
  unsupportedEntry: '지원하지 않는 파일입니다.',
  unavailableMetadata: '날짜 정보를 읽을 수 없습니다.',
  ruleLimit: '처리 한도를 초과했습니다.',
  laterBatch: '나중에 한 작업을 먼저 되돌려야 합니다',
  io: '파일 이름을 바꿀 수 없습니다. 파일을 닫거나 폴더 권한을 확인하세요.',
};
const warningLabels: Record<WarningKind, string> = {
  extensionChange: '확장자가 바뀌는 파일',
  exifFallback: '촬영일이 없어 수정일을 썼습니다',
  modifiedContent: '내용이 수정되었습니다.',
  legacyPathLength: '전체 경로가 260자를 넘습니다',
};
export const reasonLabel = (reason: ConflictKind) => t(reasons[reason]);
export const warningLabel = (reason: WarningKind) => t(warningLabels[reason]);
const statusLabels = {
  changed: '변경',
  unchanged: '그대로',
  pending: '계산 중',
  blocked: '문제',
  skipped: '제외',
};
function traceLabel(step: TraceStep, s: RenamerStore) {
  const r = s.rules.find((r) => r.id === step.ruleId);
  return r ? ruleLabel(r.type) : t('자동 해결');
}
export function PreviewPane({
  s,
  view,
  resetView,
  runButtonRef,
}: {
  s: RenamerStore;
  view: ViewFilter;
  resetView: () => void;
  runButtonRef: Ref<HTMLButtonElement>;
}) {
  const [start, setStart] = useState(0);
  const [page, setPage] = useState<{ rows: PreviewRow[]; count: number; offset: number; planId: string }>({
    rows: [],
    count: 0,
    offset: 0,
    planId: '',
  });
  useLayoutEffect(() => s.setShownPlanId(page.planId), [page.planId, s.setShownPlanId]);
  const [focused, focus] = useState<string | null>(null);
  const [expanded, expand] = useState<string | null>(null);
  const [trace, setTrace] = useState<TraceStep[]>([]);
  const anchor = useRef<string | null>(null);
  const [offsetKey, setOffsetKey] = useState(view);
  if (offsetKey !== view) {
    setOffsetKey(view);
    if (start) setStart(0);
  }
  const indices = useMemo(() => {
    let index = 0;
    return s.targets.map((f) => {
      const n = index;
      if (s.selected.has(f.id)) index++;
      return n;
    });
  }, [s.targets, s.selected]);
  const filterActive = Boolean(view.query || view.status || view.warning || view.auto);
  const onRange = useCallback((i: number) => setStart(Math.floor(Math.max(0, i) / 64) * 64), []);
  useEffect(() => {
    let active = true;
    if (!s.plan) return;
    const plan = s.plan;
    const load = async () => {
      const offset = filterActive ? start : (indices[start] ?? 0);
      const result = await s.api.previewRows(
        plan.planId,
        view.status,
        view.warning,
        view.query || null,
        view.auto,
        offset,
        192,
      );
      if (!active) return;
      if (filterActive) {
        if (start >= result.count && start > 0) {
          setStart(0);
          return;
        }
        setPage({ ...result, offset: start, planId: plan.planId });
      } else {
        if (start >= s.targets.length && start > 0) {
          setStart(0);
          return;
        }
        const lookup = new Map(result.rows.map((r) => [r.fileId, r]));
        const rows = s.targets.slice(start, start + 192).map(
          (f): PreviewRow =>
            lookup.get(f.id) ?? {
              fileId: f.id,
              before: f.name,
              after: f.name,
              status: 'unchanged',
              diff: [],
              conflicts: [],
              warnings: [],
              autoResolved: [],
              invalidRanges: [],
            },
        );
        setPage({ count: s.targets.length, offset: start, rows, planId: plan.planId });
      }
    };
    void load().catch((e) => {
      if (active) s.report(e);
    });
    return () => {
      active = false;
    };
  }, [s.api, s.plan, s.targets, indices, s.report, view, start, filterActive]);
  useEffect(() => {
    let active = true;
    setTrace([]);
    if (expanded && s.plan && s.selected.has(expanded))
      void s.api
        .previewTrace(s.plan.planId, expanded)
        .then((rows) => {
          if (active) setTrace(rows);
        })
        .catch((e) => {
          if (active) s.report(e);
        });
    return () => {
      active = false;
    };
  }, [expanded, s.plan, s.selected, s.api, s.report]);
  const totals = s.plan?.totals;
  const last = s.history.find((r) => r.remaining > 0);
  const mayRun = Boolean(
    s.plan?.ready &&
    s.plan.planId === s.shownPlanId &&
    totals?.changed &&
    !(s.settings.conflictPolicy === 'block' && totals.blocked) &&
    !s.busy &&
    !s.paused &&
    !s.recovery.length,
  );
  const order = s.sort.by === 'manual' ? 'manual' : s.sort.by + '-' + s.sort.direction;
  const restoreFocus = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (s.banner?.undo) restoreFocus.current?.focus();
  }, [s.banner]);
  const toggle = (id: string, shift: boolean) => {
    if (!s.busy) {
      s.toggle(id, shift, anchor.current);
      anchor.current = id;
    }
  };
  const journalUnavailable = s.recovery.includes('__journal_corrupt__');
  const recoveryId = s.recovery.find((id) => id !== '__journal_corrupt__');
  const emptySession = s.data?.files.length === 0;
  return (
    <main className="br-main">
      <div className="br-filterbar" aria-label={t('실행 대상')}>
        <strong>{t('실행 대상')}</strong>
        <TextInput
          value={s.keyword}
          onChange={s.setKeyword}
          disabled={s.busy}
          aria-label={t('이름으로 대상 거르기')}
          placeholder={t('이름으로 대상 거르기')}
        />
        <TextInput
          value={s.extension}
          onChange={s.setExtension}
          disabled={s.busy}
          aria-label={t('확장자로 대상 거르기')}
          placeholder={t('확장자')}
        />
        <Select
          aria-label={t('정렬')}
          value={order}
          disabled={s.busy}
          onChange={(key) => {
            if (key === 'manual') s.setSort({ by: 'manual' });
            else {
              const [by, dir] = key.split('-');
              s.setSort({ by: by as 'name' | 'modified' | 'size', direction: dir as 'asc' | 'desc' });
            }
          }}
          options={[
            { value: 'manual', label: t('수동 순서') },
            ...(['name', 'modified', 'size'] as const).flatMap((v, i) =>
              ['asc', 'desc'].map((d) => ({
                value: v + '-' + d,
                label: t(['지금 이름', '수정일', '크기'][i]) + (d === 'asc' ? ' ↑' : ' ↓'),
              })),
            ),
          ]}
        />
      </div>
      {journalUnavailable ? (
        <Banner
          tone="warn"
          message={t('되돌리기 이력 파일이 손상되어 별도 백업했습니다. 새 이력으로 시작하시겠습니까?')}
          actionLabel={t('새 이력으로 시작')}
          onAction={() => void s.resetJournal()}
        />
      ) : recoveryId && (
        <RecoveryPanel s={s} id={recoveryId} key={recoveryId} />
      )}
      <div
        className="br-main__table"
        onKeyDown={(e) => {
          if (s.busy) return;
          if (e.altKey && focused && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
            e.preventDefault();
            s.moveFile(focused, e.key === 'ArrowUp' ? -1 : 1);
          }
          if (e.ctrlKey && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            s.selectAll(true);
          }
          if (e.key === 'Delete' && focused && s.selected.has(focused)) {
            e.preventDefault();
            toggle(focused, false);
          }
        }}
      >
        <VirtualTable
          ariaLabel={t('파일 이름 미리보기')}
          totalCount={emptySession ? 0 : page.count}
          rows={emptySession ? [] : page.rows}
          rowOffset={emptySession ? 0 : page.offset}
          selectedIds={s.selected}
          focusedId={focused}
          expandedId={expanded}
          onVisibleRangeChange={onRange}
          onFocusRow={focus}
          onToggleSelect={toggle}
          onToggleExpand={(id) => expand((prev) => (prev === id ? null : id))}
          header={
            <>
              <span role="columnheader">
                <input
                  type="checkbox"
                  aria-label={t('모두 고르기')}
                  checked={s.targets.length > 0 && s.selected.size === s.targets.length}
                  disabled={s.busy}
                  onChange={(e) => s.selectAll(e.target.checked)}
                />
              </span>
              <span role="columnheader">{t('번호')}</span>
              <span role="columnheader">{t('지금 이름')}</span>
              <span role="columnheader">{t('바뀔 이름')}</span>
              <span role="columnheader">{t('상태')}</span>
              <span />
            </>
          }
          renderRowCells={(r, i) => (
            <>
              <span role="gridcell">
                <input
                  type="checkbox"
                  tabIndex={-1}
                  aria-label={t('{0} 포함', r.before)}
                  checked={s.selected.has(r.fileId)}
                  disabled={s.busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(r.fileId, e.shiftKey);
                    focus(r.fileId);
                  }}
                  onChange={() => {}}
                />
              </span>
              <span role="gridcell" className="br-num">
                {i + 1}
              </span>
              <span role="gridcell" className="br-name" title={r.before}>
                <DiffText mode="before" {...r} />
              </span>
              <span role="gridcell" className="br-name" title={r.after ?? ''}>
                <DiffText mode="after" {...r} />
              </span>
              <span role="gridcell">
                {r.autoResolved.length > 0 ? (
                  <StatusBadge
                    tone="auto"
                    label={t('자동 해결')}
                    detail={r.autoResolved
                      .map((d) => reasonLabel(d.reason) + ' · ' + d.before + ' → ' + d.after)
                      .join('\n')}
                  />
                ) : (
                  <StatusBadge
                    tone={
                      !s.selected.has(r.fileId)
                        ? 'held'
                        : r.status === 'blocked'
                          ? 'error'
                          : r.status === 'skipped'
                            ? 'held'
                            : r.warnings.length
                              ? 'warn'
                              : r.status
                    }
                    label={!s.selected.has(r.fileId) ? t('제외') : t(statusLabels[r.status])}
                    detail={[...r.conflicts.map(reasonLabel), ...r.warnings.map(warningLabel)].join('\n')}
                  />
                )}
              </span>
              <Button
                variant="subtle"
                size="sm"
                icon={expanded === r.fileId ? 'chevronDown' : 'chevronRight'}
                aria-label={t('{0} 단계별로 보기', r.before)}
                disabled={!s.selected.has(r.fileId)}
                onClick={(e) => {
                  e.stopPropagation();
                  expand(expanded === r.fileId ? null : r.fileId);
                }}
              />
            </>
          )}
          renderExpanded={() => (
            <ol className="br-trace">
              {trace.map((step, i) => (
                <li className="br-trace__step" key={i} data-enabled={step.enabled}>
                  <strong>{traceLabel(step, s)}</strong>
                  <span>
                    {step.before} → {step.after}
                  </span>
                </li>
              ))}
            </ol>
          )}
          emptyState={
            <div className="br-empty">
              <Icon name="folder" size={32} />
              <p>
                {t(
                  !s.data?.files.length
                    ? '파일이나 폴더를 여기에 끌어 놓으세요'
                    : filterActive
                      ? '보기 조건에 맞는 파일이 없습니다.'
                      : '실행 대상이 없습니다. 입력 필터와 폴더를 확인하세요.',
                )}
              </p>
              {!s.data?.files.length ? (
                <span>{t('상단의 파일 추가 또는 폴더 추가를 눌러 시작할 수도 있습니다.')}</span>
              ) : filterActive ? (
                <Button onClick={resetView}>{t('보기 조건 지우기')}</Button>
              ) : (
                <Button icon="filePlus" disabled={s.busy} onClick={() => void s.pick('files')}>
                  {t('파일 추가')}
                </Button>
              )}
            </div>
          }
        />
      </div>
      <div className="br-banner-slot">
        <OperationFeedback s={s} />
        {s.error && (
          <Banner tone="error" message={s.error} dismissLabel={t('알림 닫기')} onDismiss={() => s.setError(null)} />
        )}
        {s.notice && (
          <Banner
            tone="warn"
            message={s.notice}
            dismissLabel={t('알림 닫기')}
            onDismiss={() => s.setNotice(null)}
          />
        )}
      </div>
      <div className="br-runbar" ref={restoreFocus} tabIndex={-1} aria-label={t('실행과 되돌리기')}>
        <Button
          ref={runButtonRef}
          icon="play"
          variant="primary"
          disabled={!mayRun}
          onClick={() => {
            restoreFocus.current?.focus({ preventScroll: true });
            void s.execute();
          }}
        >
          {t('{0}개 이름 바꾸기', totals?.changed ?? 0)}
        </Button>
        {s.operationActive && (
          <Button disabled={!s.canCancel} onClick={() => void s.cancel()}>{t('취소')}</Button>
        )}
        {s.paused ? (
          <Button icon="refresh" disabled={s.busy} onClick={s.resume}>
            {t('규칙 다시 켜기')}
          </Button>
        ) : (
          <Button icon="undo" disabled={!last || s.busy} onClick={() => void s.undo(last)}>
            {t('되돌리기')}
          </Button>
        )}
        {s.progress ? (
          <progress className="br-progress" max={s.progress.total || 1} value={s.progress.completed} />
        ) : (
          <span className="br-runbar__summary">{t('실행 대상 {0}개', s.selected.size)}</span>
        )}
      </div>
    </main>
  );
}
