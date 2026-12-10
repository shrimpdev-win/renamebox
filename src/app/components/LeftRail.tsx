import { useMemo } from 'react';
import { Button, Icon, ToggleSwitch, type IconName } from '../../ui';
import { t, getLocale } from '../../lib/i18n';
import type { Preset } from '../../lib/types';
import type { RenamerStore } from '../store/useRenamerStore';

export function LeftRail({ s, onSave }: { s: RenamerStore; onSave: () => void }) {
  const folders = s.data?.folders;
  const defaultsCount = s.presets.filter((preset) => preset.builtIn).length;
  const folderDepths = useMemo(() => {
    const depths = new Map<string, number>();
    for (const node of folders ?? []) {
      depths.set(node.id, node.parentId === null ? 0 : (depths.get(node.parentId) ?? 0) + 1);
    }
    return depths;
  }, [folders]);
  function item(label: string, icon: IconName, pressed: boolean, click: () => void, count?: number, title = label) {
    return (
      <button
        type="button"
        className="br-nav-item"
        aria-pressed={pressed}
        disabled={s.busy}
        title={title}
        onClick={click}
      >
        <Icon name={icon} />
        <span className="br-nav-item__label">{label}</span>
        {count !== undefined && <span className="br-nav-item__count">{count}</span>}
      </button>
    );
  }
  function presetRow(preset: Preset) {
    const label = preset.builtIn ? t(preset.name) : preset.name;
    return (
      <div className="br-nav-row" key={preset.id}>
        {item(label, 'sparkles', s.presetId === preset.id, () => void s.choosePreset(preset))}
        <Button
          variant="subtle"
          size="sm"
          icon="trash"
          aria-label={t('{0} 프리셋 지우기', label)}
          disabled={s.busy}
          onClick={() => void s.deletePreset(preset.id)}
        />
      </div>
    );
  }
  return (
    <nav className="br-rail" aria-label={t('실행 대상과 프리셋')} tabIndex={0}>
      <section className="br-section">
        <h2 className="br-section__title">{t('폴더')}</h2>
        <ToggleSwitch
          label={t('하위 폴더 포함')}
          checked={s.settings.includeSubfolders}
          disabled={s.busy}
          onChange={(includeSubfolders) => void s.saveSettings({ includeSubfolders })}
        />
        {item(t('전체'), 'folder', !s.folder, () => s.setFolder(''), s.data?.files.length ?? 0)}
        {folders?.map((f) => (
          <div
            className="br-nav-row"
            key={f.id}
            style={{ paddingInlineStart: Math.min(folderDepths.get(f.id) ?? 0, 6) * 10 }}
          >
            {item(
              f.displayPath.split(/[\\/]/).filter(Boolean).pop() ?? f.displayPath,
              'folder',
              s.folder === f.id,
              () => s.setFolder(f.id),
              f.fileCount,
              f.displayPath,
            )}
            {f.parentId === null && (
              <Button
                variant="subtle"
                size="sm"
                icon="close"
                aria-label={t('{0} 폴더를 목록에서 빼기', f.displayPath)}
                disabled={s.busy}
                onClick={() => void s.removeFolder(f.id)}
              />
            )}
          </div>
        ))}
      </section>
      <section className="br-section">
        <h2 className="br-section__title">
          <span>{t('프리셋')}</span>
          {s.data && defaultsCount < 9 && (
            <Button icon="refresh" size="sm" variant="subtle" disabled={s.busy} onClick={() => void s.restoreDefaultPresets()}>
              {t('기본값 복원')}
            </Button>
          )}
          <Button icon="plus" size="sm" aria-label={t('내 프리셋 저장')} disabled={s.busy} onClick={onSave}>
            {t('저장')}
          </Button>
        </h2>
        {s.presets.map(presetRow)}
        {!s.presets.length && <p className="br-hint">{t('저장한 프리셋이 없습니다.')}</p>}
      </section>
      <section className="br-section">
        <h2 className="br-section__title">
          <span>{t('최근 작업')}</span>
          <Button size="sm" variant="subtle" onClick={() => s.setHistoryOpen(true)}>
            {t('모두 보기')}
          </Button>
        </h2>
        {s.history.slice(0, 5).map((r) => (
          <div key={r.batchId}>
            {item(
              t('{0}개 바꿈', r.applied) +
                ' · ' +
                new Date(r.startedAtMs).toLocaleTimeString(getLocale(), {
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              'history',
              false,
              () => void s.showBatch(r),
            )}
          </div>
        ))}
        {!s.history.length && <p className="br-hint">{t('실행하면 여기에 남습니다.')}</p>}
      </section>
    </nav>
  );
}
