import type { Ref } from 'react';
import { Button, Select, TextInput } from '../../ui';
import { t } from '../../lib/i18n';
import type { Language, PreviewRow, WarningKind } from '../../lib/types';
import type { RenamerStore } from '../store/useRenamerStore';

export interface ViewFilter {
  query: string;
  status: PreviewRow['status'] | null;
  warning: WarningKind | null;
  auto: boolean;
}
export const allRows: ViewFilter = { query: '', status: null, warning: null, auto: false };
export const languageOptions = () => [
  { value: 'system', label: t('시스템') },
  { value: 'ko', label: t('한국어') },
  { value: 'en', label: t('영어') },
  { value: 'ja', label: t('일본어') },
  { value: 'zh', label: t('중국어 간체') },
];
export function CommandToolbar({
  s,
  view,
  setView,
  onSettings,
  onHelp,
  searchRef,
}: {
  s: RenamerStore;
  view: ViewFilter;
  setView: (v: ViewFilter) => void;
  onSettings: () => void;
  onHelp: () => void;
  searchRef: Ref<HTMLInputElement>;
}) {
  const filter = view.auto ? 'auto' : (view.warning ?? view.status ?? 'all');
  return (
    <div className="br-commandbar" role="toolbar" aria-label={t('명령')}>
      <Button
        icon="filePlus"
        variant="primary"
        disabled={s.busy}
        onClick={() => void s.pick('files')}
        title="Ctrl+O"
      >
        {t('파일 추가')}
      </Button>
      <Button icon="folderPlus" disabled={s.busy} onClick={() => void s.pick('folder')} title="Ctrl+Shift+O">
        {t('폴더 추가')}
      </Button>
      <Button icon="refresh" disabled={s.busy || !s.data} onClick={() => void s.rescan()} title={t('새로 고침')}>
        {t('새로 고침')}
      </Button>
      <span className="br-separator" />
      <Button icon="history" variant="subtle" title="Ctrl+H" onClick={() => s.setHistoryOpen(true)}>
        {t('작업 기록')}
      </Button>
      <span className="br-commandbar__spacer" />
      <TextInput
        leadingIcon="search"
        inputRef={searchRef}
        aria-label={t('목록에서 찾기')}
        placeholder={t('목록에서 찾기')}
        value={view.query}
        onChange={(query) => setView({ ...view, query })}
      />
      <Select
        aria-label={t('보기만 거르기')}
        value={filter}
        options={[
          ['all', '전체'],
          ['changed', '변경'],
          ['unchanged', '그대로'],
          ['auto', '자동 해결'],
          ['blocked', '문제'],
          ['skipped', '제외'],
          ['extensionChange', '확장자가 바뀌는 파일'],
          ['legacyPathLength', '전체 경로가 260자를 넘습니다'],
          ['exifFallback', '촬영일이 없어 수정일을 썼습니다'],
        ].map(([value, label]) => ({ value, label: t(label) }))}
        onChange={(v) =>
          setView({
            ...allRows,
            query: view.query,
            auto: v === 'auto',
            status: ['changed', 'unchanged', 'blocked', 'skipped'].includes(v)
              ? (v as PreviewRow['status'])
              : null,
            warning: ['extensionChange', 'legacyPathLength', 'exifFallback'].includes(v)
              ? (v as WarningKind)
              : null,
          })
        }
      />
      <Button
        variant="subtle"
        icon={s.settings.theme === 'dark' ? 'moon' : 'sun'}
        aria-label={t('화면 색 바꾸기')}
        disabled={s.busy}
        onClick={() => void s.saveSettings({ theme: s.settings.theme === 'dark' ? 'light' : 'dark' })}
      />
      <Select
        aria-label={t('언어')}
        value={s.settings.language}
        options={languageOptions()}
        disabled={s.busy}
        onChange={(v) => void s.saveSettings({ language: v as Language })}
      />
      <Button icon="settings" variant="subtle" aria-label={t('환경설정')} onClick={onSettings} />
      <Button icon="keyboard" variant="subtle" aria-label={t('단축키')} onClick={onHelp} />
    </div>
  );
}
