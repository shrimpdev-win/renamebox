import { useState } from 'react';
import { Button, Dialog, Select, TextInput, ToggleSwitch } from '../../ui';
import { t } from '../../lib/i18n';
import type { AppSettings, Language, ConflictPolicy } from '../../lib/types';
import type { RenamerStore } from '../store/useRenamerStore';
import { languageOptions } from './CommandToolbar';

export const policyNames: Record<ConflictPolicy, string> = {
  autoResolve: '자동 해결 (기본)',
  block: '차단 후 직접 수정',
  skipErrors: '문제 파일 제외 후 실행',
};
export function SettingsDialog({ s, close }: { s: RenamerStore; close: () => void }) {
  return (
    <Dialog open title={t('환경설정')} closeLabel={t('닫기')} onClose={close} width={440}>
      <div className="br-fields">
        <label htmlFor="policy">{t('이름에 문제가 있을 때')}</label>
        <Select
          id="policy"
          value={s.settings.conflictPolicy}
          options={Object.entries(policyNames).map(([value, key]) => ({ value, label: t(key) }))}
          disabled={s.busy}
          onChange={(v) => void s.saveSettings({ conflictPolicy: v as ConflictPolicy })}
        />
        <label htmlFor="theme">{t('화면 색')}</label>
        <Select
          id="theme"
          value={s.settings.theme}
          options={[
            ['system', '시스템'],
            ['light', '밝음'],
            ['dark', '어두움'],
          ].map(([value, key]) => ({ value, label: t(key) }))}
          disabled={s.busy}
          onChange={(v) => void s.saveSettings({ theme: v as AppSettings['theme'] })}
        />
        <label htmlFor="language">{t('언어')}</label>
        <Select
          id="language"
          value={s.settings.language}
          options={languageOptions()}
          disabled={s.busy}
          onChange={(v) => void s.saveSettings({ language: v as Language })}
        />
        <div className="br-fields__full">
          <ToggleSwitch
            checked={s.settings.includeSubfolders}
            disabled={s.busy}
            label={t('하위 폴더 포함')}
            onChange={(v) => void s.saveSettings({ includeSubfolders: v })}
          />
        </div>
      </div>
    </Dialog>
  );
}
export function SavePresetDialog({ s, close }: { s: RenamerStore; close: () => void }) {
  const [name, setName] = useState('');
  const save = () => {
    if (name.trim()) void s.savePreset(name, close);
  };
  return (
    <Dialog
      open
      title={t('내 프리셋 저장')}
      closeLabel={t('닫기')}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>{t('취소')}</Button>
          <Button variant="primary" disabled={!name.trim() || s.busy} onClick={save}>
            {t('저장')}
          </Button>
        </>
      }
    >
      <p>{t('규칙의 순서와 값, 켜짐 상태를 저장합니다. 파일 목록은 저장하지 않습니다.')}</p>
      <label htmlFor="preset-name">{t('프리셋 이름')}</label>
      <TextInput
        id="preset-name"
        value={name}
        onChange={setName}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) save();
        }}
      />
    </Dialog>
  );
}
export function ConfirmDialog({ item }: { item: NonNullable<RenamerStore['confirm']> }) {
  const [date, setDate] = useState(item.date ?? '');
  const [name, setName] = useState('');
  const answer = item.text ? name.trim() : (item.date !== undefined ? date : 'yes');
  return (
    <Dialog
      open
      title={item.title}
      closeLabel={t('닫기')}
      onClose={() => item.finish(null)}
      footer={
        <>
          <Button onClick={() => item.finish(null)}>{t('취소')}</Button>
          {item.secondary && <Button onClick={() => item.finish('save')}>{item.secondary}</Button>}
          <Button
            variant="primary"
            disabled={!answer}
            onClick={() => item.finish(answer)}
          >
            {item.accept}
          </Button>
        </>
      }
    >
      {item.detail && <p style={{ whiteSpace: 'pre-line' }}>{item.detail}</p>}
      {item.date !== undefined && (
        <TextInput type="date" value={date} onChange={setDate} aria-label={t('날짜')} />
      )}
      {item.text && (
        <label className="br-field">
          <span>{t('프리셋 이름')}</span>
          <TextInput value={name} onChange={setName} aria-label={t('프리셋 이름')} />
        </label>
      )}
    </Dialog>
  );
}
export function ShortcutsDialog({ close }: { close: () => void }) {
  return (
    <Dialog open title={t('단축키')} closeLabel={t('닫기')} onClose={close}>
      <dl className="br-shortcuts">
        {[
          ['Ctrl+O', '파일 추가'],
          ['Ctrl+Shift+O', '폴더 추가'],
          ['Ctrl+Enter', '이름 바꾸기'],
          ['Ctrl+Z', '되돌리기'],
          ['Ctrl+H', '작업 기록'],
          ['Ctrl+S', '내 프리셋 저장'],
          ['Ctrl+,', '환경설정'],
          ['Ctrl+F', '목록에서 찾기'],
          ['Alt+↑ / ↓', '규칙이나 줄의 순서 바꾸기'],
          ['Space', '고른 줄 포함·제외'],
          ['Enter', '단계별로 보기'],
          ['Esc', '메뉴·창 닫기'],
          ['F1', '단축키'],
        ].map(([key, label]) => (
          <div key={key}>
            <dt>
              <kbd>{key}</kbd>
            </dt>
            <dd>{t(label)}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
