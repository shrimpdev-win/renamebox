import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauriRuntime } from './lib/api';
import { t, useLocale } from './lib/i18n';
import { Splitter, TitleBar } from './ui';
import { useRenamerStore } from './app/store/useRenamerStore';
import { LeftRail } from './app/components/LeftRail';
import { CommandToolbar, allRows, type ViewFilter } from './app/components/CommandToolbar';
import { PreviewPane } from './app/components/PreviewPane';
import { RuleInspector } from './app/components/RuleInspector';
import { ConfirmDialog, policyNames, SavePresetDialog, SettingsDialog, ShortcutsDialog } from './app/components/Dialogs';
import { HistoryDialog } from './app/components/HistoryDialog';
import './app/shell.css';

export default function App() {
  const locale = useLocale(),
    s = useRenamerStore();
  const [dialog, setDialog] = useState<'settings' | 'save' | 'help' | 'regex' | null>(null);
  const [view, setView] = useState<ViewFilter>(allRows);
  const [widths, setWidths] = useState([216, 336]);
  const [maximized, setMaximized] = useState(false);
  const [dragging, setDragging] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const native = isTauriRuntime();
  useEffect(() => {
    if (!native) return;
    const w = getCurrentWindow();
    let stopped = false;
    void w.setTitle(t('리네임박스')).catch(() => {});
    const changed = () => {
      void w
        .isMaximized()
        .then((v) => {
          if (!stopped) setMaximized(v);
        })
        .catch(() => {});
    };
    changed();
    const resize = w.onResized(changed);
    const drop = w.onDragDropEvent(({ payload }) => {
      if (!stopped) setDragging(payload.type === 'over' || payload.type === 'enter');
    });
    return () => {
      stopped = true;
      for (const listener of [resize, drop]) void listener.then((off) => off()).catch(() => {});
    };
  }, [native, locale]);
  useEffect(() => {
    if (!native || !s.operationActive) return;
    const guard = getCurrentWindow().onCloseRequested((e) => e.preventDefault());
    return () => {
      void guard.then((off) => off()).catch(() => {});
    };
  }, [native, s.operationActive]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.repeat && (e.key === 'Enter' || (e.ctrlKey && e.key.toLowerCase() === 'z'))) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (dialog || s.confirm || s.historyOpen || e.defaultPrevented) return;
      const editing =
        e.target instanceof HTMLElement &&
        ((['INPUT', 'TEXTAREA'].includes(e.target.tagName) &&
          !['checkbox', 'button'].includes((e.target as HTMLInputElement).type)) ||
          e.target.isContentEditable);
      const key = e.key.toLowerCase();
      if (e.ctrlKey && !e.altKey && !e.metaKey) {
        if (key === 'z' && editing) return;
        const actions: Record<string, () => void> = {
          o: () => void s.pick(e.shiftKey ? 'folder' : 'files'),
          s: () => setDialog('save'),
          h: () => s.setHistoryOpen(true),
          ',': () => setDialog('settings'),
          f: () => search.current?.focus(),
          z: () => void s.undo(s.history.find((r) => r.remaining > 0)),
          enter: () => runButton.current?.click(),
        };
        if (actions[key]) {
          e.preventDefault();
          if (!e.repeat) actions[key]();
        }
      } else if (e.key === 'F1') {
        e.preventDefault();
        setDialog('help');
      }
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [s, dialog]);
  const zoom = (n: number, d: number) =>
    setWidths((w) =>
      w.map((v, i) => (i === n ? Math.max(n ? 240 : 160, Math.min(n ? 480 : 320, v + d)) : v)),
    );
  const windowAction = (action: 'minimize' | 'toggleMaximize' | 'close') => {
    if (native) void getCurrentWindow()[action]().catch(s.report);
  };
  const menus = [
    {
      id: 'file',
      label: t('파일'),
      items: [
        { id: 'open', label: t('파일 추가'), shortcut: 'Ctrl+O', onSelect: () => void s.pick('files') },
        {
          id: 'folder',
          label: t('폴더 추가'),
          shortcut: 'Ctrl+Shift+O',
          onSelect: () => void s.pick('folder'),
        },
        { id: 'save', label: t('내 프리셋 저장'), shortcut: 'Ctrl+S', onSelect: () => setDialog('save') },
      ],
    },
    {
      id: 'edit',
      label: t('편집'),
      items: [
        {
          id: 'undo',
          label: t('되돌리기'),
          shortcut: 'Ctrl+Z',
          disabled: !s.history.some((r) => r.remaining),
          onSelect: () => void s.undo(s.history.find((r) => r.remaining > 0)),
        },
        { id: 'prefs', label: t('환경설정'), shortcut: 'Ctrl+,', onSelect: () => setDialog('settings') },
      ],
    },
    {
      id: 'view',
      label: t('보기'),
      items: [
        { id: 'history', label: t('작업 기록'), shortcut: 'Ctrl+H', onSelect: () => s.setHistoryOpen(true) },
        {
          id: 'find',
          label: t('목록에서 찾기'),
          shortcut: 'Ctrl+F',
          onSelect: () => search.current?.focus(),
        },
      ],
    },
    {
      id: 'help',
      label: t('도움말'),
      items: [
        { id: 'keys', label: t('단축키'), shortcut: 'F1', onSelect: () => setDialog('help') },
        { id: 'regex', label: t('정규식 예시·가이드'), onSelect: () => setDialog('regex') },
      ],
    },
  ];
  return (
    <div className="br-app">
      <TitleBar
        title={t('리네임박스')}
        menus={menus}
        isMaximized={maximized}
        closeLabel={t('닫기')}
        minimizeLabel={t('최소화')}
        maximizeLabel={t('최대화')}
        restoreLabel={t('창 복원')}
        onMinimize={native ? () => windowAction('minimize') : undefined}
        onToggleMaximize={native ? () => windowAction('toggleMaximize') : undefined}
        onClose={native ? () => windowAction('close') : undefined}
      />
      <CommandToolbar
        s={s}
        view={view}
        setView={setView}
        searchRef={search}
        onSettings={() => setDialog('settings')}
        onHelp={() => setDialog('help')}
      />
      <div
        className="br-body"
        style={
          { '--br-rail-width': widths[0] + 'px', '--br-inspector-width': widths[1] + 'px' } as CSSProperties
        }
      >
        <LeftRail s={s} onSave={() => setDialog('save')} />
        <Splitter ariaLabel={t('왼쪽 칸 너비')} onResize={(d) => zoom(0, d)} />
        <PreviewPane s={s} view={view} resetView={() => setView(allRows)} runButtonRef={runButton} />
        <Splitter ariaLabel={t('오른쪽 칸 너비')} onResize={(d) => zoom(1, -d)} />
        <aside className="br-inspector" aria-label={t('규칙과 파일 정보')} tabIndex={0}>
          <div className="br-inspector__scroll">
            <RuleInspector
              rules={s.rules}
              onChange={s.editRules}
              disabled={s.busy}
              guide={{
                open: dialog === 'regex',
                show: () => setDialog('regex'),
                close: () => setDialog(null),
                resume: s.resume,
              }}
            />
          </div>
        </aside>
      </div>
      <footer className="br-statusbar">
        <span>{t('대상 {0}', s.selected.size)}</span>
        <span>{t('변경 {0}', s.plan?.totals.changed ?? 0)}</span>
        <button
          className="app-status-filter"
          aria-pressed={view.auto}
          onClick={() => setView({ ...allRows, auto: !view.auto })}
        >
          {t('자동 해결 {0}', s.plan?.totals.autoResolved ?? 0)}
        </button>
        <span>{t('문제 {0}', s.plan?.totals.blocked ?? 0)}</span>
        <span>{t('제외 {0}', s.plan?.totals.skipped ?? 0)}</span>
        <span className="br-statusbar__spacer" />
        <span>{t(policyNames[s.settings.conflictPolicy])}</span>
      </footer>
      {dragging && (
        <div className="br-dropveil">
          <strong>{t('파일이나 폴더를 여기에 끌어 놓으세요')}</strong>
        </div>
      )}
      {dialog === 'settings' && <SettingsDialog s={s} close={() => setDialog(null)} />}
      {dialog === 'save' && <SavePresetDialog s={s} close={() => setDialog(null)} />}
      {dialog === 'help' && <ShortcutsDialog close={() => setDialog(null)} />}
      {s.historyOpen && <HistoryDialog s={s} />}
      {s.confirm && <ConfirmDialog key={s.confirm.title} item={s.confirm} />}
    </div>
  );
}
