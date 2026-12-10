import { useMemo, useState } from 'react';
import { t, useLocale } from '../../lib/i18n';
import type { EntryResult } from '../../lib/types';
import { Button, Dialog, StatusBadge } from '../../ui';
import type { HistoryView, RenamerStore } from '../store/useRenamerStore';

export function entryReasonLabel(row: EntryResult) {
  switch (row.reason) {
    case null:
      return '';
    case 'targetOccupied':
      return row.undoState === 'held'
        ? t('원래 이름을 다른 파일이 쓰고 있습니다')
        : t('이 이름을 쓰는 파일이 폴더에 이미 있습니다: {0}', row.after ?? row.before);
    case 'dependency':
      return t('연결된 파일의 문제를 먼저 해결하세요.');
    case 'sourceMissing':
      return t('파일을 찾을 수 없습니다.');
    case 'sourceChanged':
      return t('앱 밖에서 이름이 바뀌었습니다');
    case 'laterBatch':
      return t('나중에 한 작업을 먼저 되돌려야 합니다');
    case 'duplicateTarget':
      return t('같은 이름이 또 있습니다: {0}', row.after ?? row.before);
    case 'invalidCharacter':
      return t('금지 문자');
    case 'reservedName':
      return t('예약어');
    case 'trailingDotOrSpace':
      return t('이름이 점이나 공백으로 끝납니다');
    case 'emptyName':
      return t('이름이 비었습니다');
    case 'componentTooLong':
      return t('이름이 255자를 넘습니다');
    case 'pathTooLong':
    case 'ruleLimit':
      return t('처리 한도를 초과했습니다.');
    case 'unavailableMetadata':
      return t('날짜 정보를 읽을 수 없습니다.');
    case 'unsupportedEntry':
      return t('지원하지 않는 파일입니다.');
    case 'locked':
      return t('다른 프로그램이 파일을 쓰고 있습니다');
    case 'accessDenied':
      return t('허용되지 않은 경로이거나 폴더 접근 권한이 없습니다.');
    case 'cancelled':
      return t('취소');
    case 'rollback':
      return t('이름 변경을 원래대로 돌렸습니다.');
    case 'io':
      return t('파일 이름을 바꿀 수 없습니다. 파일을 닫거나 폴더 권한을 확인하세요.');
  }
}

function EntryBadge({ row }: { row: EntryResult }) {
  if (row.undoState === 'held' || row.status === 'unresolved')
    return <StatusBadge tone="held" label={t('보류')} />;
  if (row.undoState === 'undone') return <StatusBadge tone="unchanged" label={t('복원됨')} />;
  if (row.status === 'skipped') return <StatusBadge tone="warn" label={t('건너뜀')} />;
  if (row.status === 'unchanged') return <StatusBadge tone="unchanged" label={t('그대로')} />;
  return <StatusBadge tone="changed" label={t('바꿈')} />;
}

function BatchDetails({ view }: { view: HistoryView }) {
  const [page, setPage] = useState(0);
  const checked = useMemo(() => new Map(view.checks.map((row) => [row.entryId, row])), [view.checks]);
  const modified = useMemo(
    () => view.checks.filter((r) => r.warnings.includes('modifiedContent')).length,
    [view.checks],
  );
  const pageSize = 50,
    pages = Math.max(1, Math.ceil(view.rows.length / pageSize));
  const current = Math.min(page, pages - 1);

  return (
    <section className="br-history__detail" aria-label={t('파일별 결과')}>
      <strong>{t('파일별 결과')}</strong>
      <span>{view.record.displayParents.join(' · ')}</span>
      {view.check && (
        <span>
          {t('가능한 {0}개 복원', view.check.eligible)} · {t('{0}개 보류', view.check.held)}
        </span>
      )}
      {modified > 0 && (
        <p role="status">
          {t('내용이 수정된 파일 {0}개가 포함되어 있습니다. 이름만 원래대로 되돌립니다.', modified)}
        </p>
      )}
      <div className="br-list" role="list">
        {view.rows.slice(current * pageSize, (current + 1) * pageSize).map((entry) => {
          const row = checked.get(entry.entryId) ?? entry;
          const detail = entryReasonLabel(row);
          return (
            <div key={entry.entryId} className="br-list__row" role="listitem">
              <span className="br-name" title={entry.displayParent}>
                {entry.before} → {entry.after ?? '—'}
              </span>
              <EntryBadge row={row} />
              {detail && <span className="br-list__reason">{detail}</span>}
              {row.warnings.includes('modifiedContent') && (
                <span className="br-list__reason">
                  {t('내용이 수정된 파일 {0}개가 포함되어 있습니다. 이름만 원래대로 되돌립니다.', 1)}
                </span>
              )}
            </div>
          );
        })}
      </div>
      {pages > 1 && (
        <div className="br-actions">
          <Button disabled={current === 0} onClick={() => setPage(current - 1)}>
            {t('이전 페이지')}
          </Button>
          <span>
            {current + 1} / {pages}
          </span>
          <Button disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>
            {t('다음 페이지')}
          </Button>
        </div>
      )}
    </section>
  );
}

export function HistoryDialog({ s }: { s: RenamerStore }) {
  const locale = useLocale();
  const view = s.historyView;
  const check = view?.check;
  const format = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }),
    [locale],
  );
  return (
    <Dialog
      open={s.historyOpen}
      title={t('작업 기록')}
      closeLabel={t('닫기')}
      onClose={() => s.setHistoryOpen(false)}
      width={760}
      footer={
        <>
          {check && view && (
            <Button
              icon="undo"
              variant="primary"
              disabled={!check.eligible || !!check.held || s.busy}
              onClick={() => void s.undo(view.record, false)}
            >
              {t('전체 복원')}
            </Button>
          )}
          {check && view && check.held > 0 && (
            <Button
              icon="undo"
              disabled={!check.eligible || s.busy}
              onClick={() => void s.undo(view.record, true)}
            >
              {t('가능한 {0}개 복원', check.eligible)}
            </Button>
          )}
          <Button onClick={() => s.setHistoryOpen(false)}>{t('닫기')}</Button>
        </>
      }
    >
      {!s.history.length ? (
        <p>{t('아직 한 작업이 없습니다.')}</p>
      ) : (
        <div className="br-history">
          <div className="br-history__batches br-list" role="list" aria-label={t('작업 기록')}>
            {s.history.map((record) => (
              <div className="br-list__row" key={record.batchId} role="listitem">
                <Button
                  active={record.batchId === view?.record.batchId}
                  disabled={s.busy}
                  onClick={() => void s.showBatch(record)}
                  aria-pressed={record.batchId === view?.record.batchId}
                >
                  {format.format(record.startedAtMs)} · {t('{0}개 바꿈', record.applied)}
                </Button>
              </div>
            ))}
          </div>
          {view ? (
            <BatchDetails key={view.record.batchId} view={view} />
          ) : (
            <p>{t('작업을 선택하면 파일별 결과를 볼 수 있습니다.')}</p>
          )}
        </div>
      )}
    </Dialog>
  );
}
