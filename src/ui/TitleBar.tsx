import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useDialogOpen } from './dialogStack';
import { Icon, type IconName } from './Icon';
import { cx, ignoreHeldEnter } from './utils';

export interface MenuAction {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  /** Alone (no label): a divider. With a label: a divider above the item. */
  separator?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
}

export interface TitleBarProps {
  title: string;
  subtitle?: string;
  menus?: Array<{ id: string; label: string; items: MenuAction[] }>;
  isMaximized?: boolean;
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  onClose?: () => void;
  trailing?: ReactNode;
  closeLabel: string;
  minimizeLabel: string;
  maximizeLabel: string;
  restoreLabel: string;
}

type Menus = NonNullable<TitleBarProps['menus']>;

/** Two file names, one becoming the other. */
function AppMark() {
  return (
    <svg className="br-titlebar__mark" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect width="16" height="16" rx="4" fill="#005FB8" />
      <path d="M4 4.5h8M4 11.5h4" stroke="#FFFFFF" strokeOpacity=".65" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M4 8h7M9 6l2 2-2 2" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MenuBar({ menus, label, disabled }: { menus: Menus; label: string; disabled: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [tabStop, setTabStop] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const focusOnOpen = useRef<'first' | 'last' | null>(null);
  const openIndex = menus.findIndex((menu) => menu.id === openId);

  const heads = () => Array.from(barRef.current?.querySelectorAll<HTMLButtonElement>('.br-menubar__item') ?? []);
  const items = () => Array.from(barRef.current?.querySelectorAll<HTMLButtonElement>('.br-menu__item:not(:disabled)') ?? []);

  function open(index: number, focus: 'first' | 'last' | null) {
    const bar = barRef.current;
    const active = document.activeElement;
    if (openId === null) returnTo.current = active instanceof HTMLElement && !bar?.contains(active) ? active : null;
    focusOnOpen.current = focus;
    setOpenId(menus[index].id);
    setTabStop(index);
    if (!focus) heads()[index]?.focus();
  }

  function close(focusHead: boolean) {
    const index = openIndex;
    setOpenId(null);
    if (focusHead) heads()[index]?.focus();
  }

  useEffect(() => {
    if (openId === null || !focusOnOpen.current) return;
    const list = items();
    (focusOnOpen.current === 'first' ? list[0] : list[list.length - 1])?.focus();
    focusOnOpen.current = null;
  }, [openId]);

  useEffect(() => {
    if (openId === null) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !barRef.current?.contains(event.target)) setOpenId(null);
    };
    const blur = () => setOpenId(null);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
      window.removeEventListener('blur', blur);
    };
  }, [openId]);

  function select(item: MenuAction) {
    const back = returnTo.current;
    setOpenId(null);
    // Focus goes back first, so a dialog the action opens can return there.
    if (back?.isConnected) back.focus({ preventScroll: true });
    else heads()[openIndex]?.focus();
    item.onSelect?.();
  }

  function moveHead(step: number) {
    const from = openIndex >= 0 ? openIndex : heads().indexOf(document.activeElement as HTMLButtonElement);
    const next = (from + step + menus.length) % menus.length;
    if (openIndex >= 0) open(next, 'first');
    else {
      setTabStop(next);
      heads()[next]?.focus();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    ignoreHeldEnter(event);
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const head = heads().indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case 'ArrowRight':
        moveHead(1);
        break;
      case 'ArrowLeft':
        moveHead(-1);
        break;
      case 'ArrowDown':
      case 'ArrowUp': {
        const down = event.key === 'ArrowDown';
        if (openIndex < 0) open(Math.max(0, head), down ? 'first' : 'last');
        else if (at < 0) (down ? list[0] : list[list.length - 1])?.focus();
        else list[(at + (down ? 1 : -1) + list.length) % list.length]?.focus();
        break;
      }
      case 'Home':
      case 'End':
        if (at < 0) return;
        list[event.key === 'Home' ? 0 : list.length - 1]?.focus();
        break;
      case 'Escape':
        if (openIndex < 0) return;
        close(true);
        break;
      case 'Tab':
        if (openIndex >= 0) close(true);
        return;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      ref={barRef}
      className="br-menubar"
      role="menubar"
      aria-label={label}
      inert={disabled}
      onKeyDown={handleKeyDown}
    >
      {menus.map((menu, index) => (
        <div key={menu.id} className="br-menubar__slot" role="none">
          <button
            type="button"
            role="menuitem"
            className="br-menubar__item"
            aria-haspopup="menu"
            aria-expanded={menu.id === openId}
            tabIndex={index === Math.min(tabStop, menus.length - 1) ? 0 : -1}
            // The press itself must not move focus: `open` needs to know where it was.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              if (menu.id === openId) close(false);
              // detail 0 = Enter/Space
              else open(index, event.detail === 0 ? 'first' : null);
            }}
            onPointerEnter={() => {
              if (openId !== null && openId !== menu.id) open(index, null);
            }}
          >
            {menu.label}
          </button>
          {menu.id === openId && (
            <div className="br-menu" role="menu" aria-label={menu.label}>
              {menu.items.map((item) =>
                item.separator && !item.label ? (
                  <div key={item.id} className="br-menu__divider" role="separator" />
                ) : (
                  <MenuItem key={item.id} item={item} onSelect={() => select(item)} />
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function MenuItem({ item, onSelect }: { item: MenuAction; onSelect: () => void }) {
  return (
    <>
      {item.separator && <div className="br-menu__divider" role="separator" />}
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className={cx('br-menu__item', item.danger && 'br-menu__item--danger')}
        disabled={item.disabled}
        onPointerMove={(event) => event.currentTarget.focus({ preventScroll: true })}
        onClick={onSelect}
      >
        <span className="br-menu__label">{item.label}</span>
        {item.shortcut && <span className="br-menu__shortcut">{item.shortcut}</span>}
      </button>
    </>
  );
}

interface CaptionProps {
  icon: IconName;
  label: string;
  onClick: () => void;
  close?: boolean;
}

/** Like native caption buttons, they never take focus. */
function CaptionButton({ icon, label, onClick, close }: CaptionProps) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className={cx('br-caption-button', close && 'br-caption-button--close')}
      aria-label={label}
      title={label}
      onMouseDown={(event: MouseEvent) => event.preventDefault()}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

export function TitleBar({
  title,
  subtitle,
  menus = [],
  isMaximized = false,
  onMinimize,
  onToggleMaximize,
  onClose,
  trailing,
  closeLabel,
  minimizeLabel,
  maximizeLabel,
  restoreLabel,
}: TitleBarProps) {
  const dialogOpen = useDialogOpen();
  const text = subtitle ? `${title} — ${subtitle}` : title;
  return (
    <header className="br-titlebar" data-tauri-drag-region="">
      <AppMark />
      {menus.length > 0 && <MenuBar menus={menus} label={title} disabled={dialogOpen} />}
      <h1 className="br-titlebar__title" title={text} data-tauri-drag-region="">
        {text}
      </h1>
      {trailing && <div className="br-titlebar__trailing">{trailing}</div>}
      <div className="br-titlebar__captions">
        {onMinimize && <CaptionButton icon="minimize" label={minimizeLabel} onClick={onMinimize} />}
        {onToggleMaximize && (
          <CaptionButton
            icon={isMaximized ? 'restore' : 'maximize'}
            label={isMaximized ? restoreLabel : maximizeLabel}
            onClick={onToggleMaximize}
          />
        )}
        {onClose && <CaptionButton icon="close" label={closeLabel} onClick={onClose} close />}
      </div>
    </header>
  );
}
