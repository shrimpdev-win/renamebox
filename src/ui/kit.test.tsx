import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as kit from './index';
import { Banner, Button, Dialog, Icon, Select, Splitter, StatusBadge, TextInput, TitleBar, Toast, ToggleSwitch } from './index';

afterEach(cleanup);

const captions = { closeLabel: 'close', minimizeLabel: 'minimize', maximizeLabel: 'maximize', restoreLabel: 'restore' };

describe('index', () => {
  it('exports the thirteen components of the contract', () => {
    expect(Object.keys(kit).sort()).toEqual(
      ['Banner', 'Button', 'Dialog', 'DiffText', 'Icon', 'Select', 'Splitter', 'StatusBadge', 'TextInput', 'TitleBar', 'Toast', 'ToggleSwitch', 'VirtualTable'].sort(),
    );
  });
});

describe('Button and Icon', () => {
  it('is a plain button, shows its toggle state and hides its icon from readers', () => {
    render(<Button icon="undo" active>go</Button>);
    const button = screen.getByRole('button', { name: 'go' });
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('ignores a held Enter', () => {
    render(<Button>go</Button>);
    expect(fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter', repeat: true })).toBe(false);
  });

  it('draws an icon at the asked size', () => {
    const { container } = render(<Icon name="sparkles" size={20} />);
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('20');
  });
});

describe('TitleBar', () => {
  const onSelect = vi.fn();
  const menus = [
    { id: 'file', label: 'File', items: [
      { id: 'add', label: 'Add', shortcut: 'Ctrl+O', onSelect },
      { id: 'off', label: 'Off', disabled: true },
      { id: 's', label: '', separator: true },
      { id: 'quit', label: 'Quit', danger: true },
    ] },
    { id: 'edit', label: 'Edit', items: [{ id: 'undo', label: 'Undo' }] },
  ];

  it('shows the caption buttons it has handlers for and swaps maximize with restore', () => {
    const onToggleMaximize = vi.fn();
    const view = render(<TitleBar title="App" {...captions} onToggleMaximize={onToggleMaximize} />);
    expect(screen.queryByRole('button', { name: 'close' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'maximize' }));
    expect(onToggleMaximize).toHaveBeenCalledOnce();
    view.rerender(<TitleBar title="App" {...captions} isMaximized onToggleMaximize={onToggleMaximize} />);
    expect(screen.getByRole('button', { name: 'restore' })).toBeTruthy();
  });

  it('opens, moves between menus with arrows, skips disabled items and closes with Esc', () => {
    render(<TitleBar title="App" subtitle="photos" menus={menus} {...captions} />);
    expect(screen.getByRole('heading').textContent).toBe('App — photos');
    const head = screen.getByRole('menuitem', { name: 'File' });
    head.focus();
    fireEvent.keyDown(head, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('Add');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Quit');
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement?.textContent).toBe('Undo');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement?.textContent).toBe('Edit');
  });

  it('gives focus back before running the action, and closes on a press outside', () => {
    render(<><input aria-label="field" /><TitleBar title="App" menus={menus} {...captions} /></>);
    const field = screen.getByLabelText('field');
    field.focus();
    onSelect.mockImplementation(() => expect(document.activeElement).toBe(field));
    fireEvent.click(screen.getByRole('menuitem', { name: 'File' }), { detail: 1 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Add/ }));
    expect(onSelect).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('menuitem', { name: 'File' }), { detail: 1 });
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('Dialog', () => {
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <TitleBar title="App" menus={[{ id: 'm', label: 'File', items: [] }]} {...captions} />
        <button onClick={() => setOpen(true)}>opener</button>
        <Dialog open={open} title="Title" onClose={() => setOpen(false)} closeLabel="close" footer={<button>ok</button>}>
          <input aria-label="first" />
        </Dialog>
      </>
    );
  }

  it('traps focus, blocks the menus, closes with Esc and gives focus back', () => {
    render(<Host />);
    const opener = screen.getByText('opener');
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole('dialog', { name: 'Title' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('first'));
    expect(document.querySelector('.br-menubar')?.hasAttribute('inert')).toBe(true);
    screen.getByText('ok').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'close' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText('ok'));
    act(() => opener.focus());
    expect(document.activeElement).toBe(screen.getByText('ok'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.querySelector('.br-menubar')?.hasAttribute('inert')).toBe(false);
  });
});

describe('Banner, Toast, StatusBadge', () => {
  it('announces, offers its actions and does not take focus', () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    render(<Banner tone="success" message="done" detail="12" actionLabel="undo" onAction={onAction} actionTestId="undo" onDismiss={onDismiss} dismissLabel="dismiss" />);
    expect(screen.getByRole('status').textContent).toContain('done');
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByTestId('undo'));
    fireEvent.click(screen.getByRole('button', { name: 'dismiss' }));
    expect(onAction).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
    cleanup();
    render(<Banner tone="error" message="bad" />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps the toast region mounted without a message', () => {
    const view = render(<Toast message={null} />);
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    view.rerender(<Toast message="saved" tone="success" />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region.textContent).toBe('saved');
  });

  it('gives the reason to the mouse, the keyboard and screen readers', () => {
    render(<StatusBadge tone="auto" label="Auto" detail="name was taken" />);
    const badge = screen.getByLabelText('Auto: name was taken');
    expect(badge.getAttribute('title')).toBe('name was taken');
    expect(badge.tabIndex).toBe(0);
    act(() => badge.focus());
    expect(document.querySelector('.br-tooltip')?.textContent).toBe('name was taken');
    act(() => badge.blur());
    expect(document.querySelector('.br-tooltip')).toBeNull();
    cleanup();
    render(<StatusBadge tone="unchanged" label="Same" />);
    expect(screen.getByText('Same').closest('[tabindex]')).toBeNull();
  });
});

describe('form controls', () => {
  it('toggles, types and selects', () => {
    const onToggle = vi.fn();
    const onText = vi.fn();
    const onSelect = vi.fn();
    const ref = { current: null as HTMLInputElement | null };
    render(
      <>
        <ToggleSwitch checked={false} onChange={onToggle} label="Sub" />
        <TextInput value="" onChange={onText} aria-label="name" invalid inputRef={ref} />
        <Select value="a" options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} onChange={onSelect} aria-label="pick" />
      </>,
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Sub' }));
    fireEvent.click(screen.getByText('Sub'));
    expect(onToggle.mock.calls).toEqual([[true], [true]]);
    fireEvent.change(screen.getByLabelText('name'), { target: { value: 'x' } });
    expect(onText).toHaveBeenCalledWith('x');
    expect(ref.current?.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(screen.getByLabelText('pick'), { target: { value: 'b' } });
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('resizes by drag and by keyboard', () => {
    const onResize = vi.fn();
    render(<Splitter onResize={onResize} ariaLabel="width" />);
    const bar = screen.getByRole('separator', { name: 'width' });
    fireEvent.pointerDown(bar, { button: 0, pointerId: 1, clientX: 100 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 130 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 120 });
    fireEvent.pointerUp(bar, { pointerId: 1 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 500 });
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    fireEvent.keyDown(bar, { key: 'ArrowRight', shiftKey: true });
    expect(onResize.mock.calls.flat()).toEqual([30, -10, -10, 40]);
  });
});
