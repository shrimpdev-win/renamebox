import { useState } from 'react';
import { t } from '../../lib/i18n';
import type { ExecutionResult } from '../../lib/types';
import { Banner, Button } from '../../ui';
import type { RenamerStore } from '../store/useRenamerStore';
import { entryReasonLabel } from './HistoryDialog';

function outcomeMessage(result: ExecutionResult, undo: boolean) {
  switch (result.outcome) {
    case 'rolledBack':
      return undo ? t('되돌리기에 실패해 시작 전 상태로 돌렸습니다') : t('실행에 실패해 모두 원래대로 돌렸습니다');
    case 'cancelled':
      return undo ? t('되돌리기를 취소했습니다.') : t('이름 바꾸기를 취소했습니다.');
    case 'recoveryRequired':
      return undo ? t('되돌리기를 마치려면 복구가 필요합니다.') : t('이름 바꾸기를 마치려면 복구가 필요합니다.');
    case 'partial':
      return undo
        ? t('{0}개 이름을 되돌렸습니다. 일부 파일은 보류했습니다.', result.applied)
        : t('{0}개 이름을 바꿨습니다. 일부 파일은 바꾸지 못했습니다.', result.applied);
    case 'succeeded':
      return undo ? t('{0}개 이름을 원래대로 되돌렸습니다.', result.applied) : t('{0}개 이름을 바꿨습니다.', result.applied);
  }
}

export function OperationFeedback({ s }: { s: RenamerStore }) {
  if (!s.banner) return null;
  const { result, undo, modified, rows } = s.banner;
  const finished = result.outcome === 'succeeded' || result.outcome === 'partial';
  const record = !undo && finished && result.applied > 0
    ? s.history.find((item) => item.batchId === result.batchId && item.remaining > 0)
    : undefined;
  const representative = rows.find((r) => r.reason && !['rollback', 'dependency', 'cancelled'].includes(r.reason)) ?? rows[0];
  const details = [
    representative && [representative.before, entryReasonLabel(representative)].filter(Boolean).join(' · '),
    modified && t('내용이 수정되었습니다.'),
    result.skipped > 0 && t('{0}개 건너뜀', result.skipped),
    result.unresolved > 0 && t('{0}개 보류', result.unresolved),
  ];
  const tone = result.outcome === 'rolledBack' || result.outcome === 'recoveryRequired' ? 'error'
    : result.outcome === 'cancelled' ? 'info'
    : result.outcome === 'partial' || result.unresolved || result.skipped ? 'warn' : 'success';
  return (
    <Banner
      tone={tone}
      message={outcomeMessage(result, undo)}
      detail={details.filter(Boolean).join(' · ')}
      onDismiss={() => s.setBanner(null)}
      dismissLabel={t('알림 닫기')}
      actionLabel={record ? t('되돌리기') : undefined}
      onAction={record ? () => void s.undo(record) : undefined}
      actionTestId="banner-undo"
    />
  );
}

export function RecoveryPanel({ s, id }: { s: RenamerStore; id: string }) {
  const [page, setPage] = useState(0);
  const rows = s.recoveryRows;
  const pageSize = 30;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages - 1);
  return (
    <section className="app-recovery" aria-label={t('복구')}>
      <strong>{t('지난 작업이 끝나지 않았습니다')}</strong>
      {rows.length > 0 && (
        <ul aria-label={t('파일별 결과')}>
          {rows.slice(current * pageSize, (current + 1) * pageSize).map((row) => (
            <li key={row.entryId}>
              <strong>{row.before}</strong> · <span>{row.displayParent}</span> · {entryReasonLabel(row) || t('보류')}
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="br-actions">
          <Button size="sm" disabled={!current} onClick={() => setPage(current - 1)}>{t('이전 페이지')}</Button>
          <span>{current + 1} / {pages}</span>
          <Button size="sm" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>{t('다음 페이지')}</Button>
        </div>
      )}
      <div className="br-actions">
        <Button icon="refresh" disabled={s.busy} onClick={() => void s.recover(id)}>{t('복구 다시 시도')}</Button>
        <Button disabled={s.busy || !s.canDismissRecovery} onClick={() => void s.dismissRecovery(id)}>
          {t('이 파일은 그대로 두고 끝내기')}
        </Button>
      </div>
    </section>
  );
}
