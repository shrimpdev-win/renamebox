import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewRow } from '../lib/types';
import { VirtualTable, type VirtualTableProps } from './VirtualTable';

const TOTAL = 10_000;

function makeRow(index: number): PreviewRow {
  return {
    fileId: `f${index}`,
    before: `${index}.txt`,
    after: `new-${index}.txt`,
    status: 'changed',
    autoResolved: [],
    diff: [],
    conflicts: [],
    invalidRanges: [],
    warnings: [],
  };
}

const ALL = Array.from({ length: TOTAL }, (_, i) => makeRow(i));
const spies = { onToggleSelect: vi.fn(), onFocusRow: vi.fn(), onToggleExpand: vi.fn(), onVisibleRangeChange: vi.fn() };

function Harness({ start = null, ...props }: Partial<VirtualTableProps> & { start?: string | null }) {
  const [focused, setFocused] = useState<string | null>(start);
  return (
    <VirtualTable
      totalCount={TOTAL}
      rows={ALL}
      rowOffset={0}
      selectedIds={new Set(['f0'])}
      expandedId={null}
      header={<span role="columnheader">name</span>}
      ariaLabel="files"
      renderRowCells={(row) => (
        <>
          <input type="checkbox" aria-label={`check ${row.fileId}`} />
          <input type="text" aria-label={`text ${row.fileId}`} />
          <span role="gridcell">{row.before}</span>
        </>
      )}
      {...spies}
      {...props}
      focusedId={focused}
      onFocusRow={(id) => {
        spies.onFocusRow(id);
        setFocused(id);
      }}
    />
  );
}

const grid = () => screen.getByRole('grid');
const rows = () => document.querySelectorAll<HTMLElement>('.br-row');
const press = (key: string, init: object = {}) => fireEvent.keyDown(grid(), { key, ...init });
const focusedId = () => document.querySelector('[data-focused="true"]')?.getAttribute('data-file-id');

beforeEach(() => Object.values(spies).forEach((spy) => spy.mockClear()));
afterEach(cleanup);

describe('VirtualTable', () => {
  it('renders a bounded number of rows and reports the full count', () => {
    render(<Harness />);
    expect(rows().length).toBeGreaterThan(10);
    expect(rows().length).toBeLessThanOrEqual(50);
    expect(grid().getAttribute('aria-rowcount')).toBe(String(TOTAL + 1));
    expect(rows()[0].getAttribute('aria-rowindex')).toBe('2');
  });

  it('stays bounded while scrolling, with six rows of overscan', () => {
    render(<Harness />);
    for (const at of [1, 500, 5_000, 9_999]) {
      grid().scrollTop = at * 28;
      fireEvent.scroll(grid());
      expect(rows().length).toBeLessThanOrEqual(50);
    }
    grid().scrollTop = 5_000 * 28;
    fireEvent.scroll(grid());
    expect(rows()[0].dataset.fileId).toBe('f4994');
    expect(spies.onVisibleRangeChange).toHaveBeenLastCalledWith(4994, expect.any(Number));
  });

  it('moves focus with the arrow keys and never expands', () => {
    render(<Harness start="f0" />);
    for (let i = 0; i < 60; i++) press('ArrowDown', { repeat: i > 0 });
    expect(focusedId()).toBe('f60');
    expect(document.getElementById(grid().getAttribute('aria-activedescendant')!)?.dataset.fileId).toBe('f60');
    press('ArrowUp');
    expect(focusedId()).toBe('f59');
    for (const key of ['Home', 'End', 'PageUp', 'PageDown']) press(key);
    expect(spies.onToggleExpand).not.toHaveBeenCalled();
    expect(spies.onToggleSelect).not.toHaveBeenCalled();
  });

  it('jumps with Home, End, PageUp and PageDown and stops at the edges', () => {
    render(<Harness start="f5" />);
    press('Home');
    expect(focusedId()).toBe('f0');
    press('ArrowUp');
    expect(focusedId()).toBe('f0');
    press('PageDown');
    const page = Number(focusedId()!.slice(1));
    expect(page).toBeGreaterThan(10);
    press('PageUp');
    expect(focusedId()).toBe('f0');
    press('End');
    expect(focusedId()).toBe('f9999');
    press('ArrowDown');
    expect(focusedId()).toBe('f9999');
  });

  it('expands with Enter once, also while the key is held', () => {
    render(<Harness start="f3" />);
    press('Enter');
    press('Enter', { repeat: true });
    expect(spies.onToggleExpand).toHaveBeenCalledTimes(1);
    expect(spies.onToggleExpand).toHaveBeenCalledWith('f3');
  });

  it('toggles selection with Space and passes Shift', () => {
    render(<Harness start="f3" />);
    press(' ');
    press(' ', { repeat: true });
    press(' ', { shiftKey: true });
    expect(spies.onToggleSelect.mock.calls).toEqual([
      ['f3', false],
      ['f3', true],
    ]);
  });

  it('leaves modified keys, IME and text inputs alone', () => {
    render(<Harness start="f3" />);
    press('ArrowDown', { altKey: true });
    press('ArrowDown', { ctrlKey: true });
    press('ArrowDown', { isComposing: true });
    fireEvent.keyDown(screen.getByLabelText('text f1'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByLabelText('text f1'), { key: 'Enter' });
    expect(focusedId()).toBe('f3');
    expect(spies.onToggleExpand).not.toHaveBeenCalled();
  });

  it('lets a check box keep Space but hands the arrows to the table', () => {
    render(<Harness start="f3" />);
    const box = screen.getByLabelText('check f3');
    box.focus();
    fireEvent.keyDown(box, { key: ' ' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(spies.onToggleSelect).not.toHaveBeenCalled();
    expect(spies.onToggleExpand).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(focusedId()).toBe('f4');
    expect(document.activeElement).toBe(grid());
  });

  it('focuses a row on click without expanding it', () => {
    render(<Harness />);
    fireEvent.click(rows()[2]);
    expect(focusedId()).toBe('f2');
    expect(spies.onToggleExpand).not.toHaveBeenCalled();
  });

  it('waits for the page of a row that is not loaded', () => {
    const page = { rows: ALL.slice(0, 100), rowOffset: 0 };
    const view = render(<Harness start="f2" {...page} />);
    press('End');
    expect(spies.onFocusRow).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.br-row--loading').length).toBeGreaterThan(0);
    view.rerender(<Harness start="f2" rows={ALL.slice(9_900)} rowOffset={9_900} />);
    expect(focusedId()).toBe('f9999');
  });

  it('keeps its place when the focused row leaves the loaded page', () => {
    const view = render(<Harness start="f50" rows={ALL.slice(0, 100)} />);
    view.rerender(<Harness rows={ALL.slice(51, 200)} rowOffset={51} />);
    press('ArrowDown');
    expect(focusedId()).toBe('f51');
  });

  it('places the detail panel under its row and reports expansion', () => {
    render(<Harness start="f1" expandedId="f1" renderExpanded={(row) => <p>steps of {row.fileId}</p>} />);
    expect(screen.getByText('steps of f1')).toBeTruthy();
    expect(document.querySelector('[data-file-id="f1"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector<HTMLElement>('.br-row-detail')?.style.transform).toBe('translateY(56px)');
  });

  it('shows the empty state', () => {
    render(<Harness totalCount={0} rows={[]} emptyState={<p>nothing</p>} />);
    expect(screen.getByText('nothing')).toBeTruthy();
    press('ArrowDown');
    expect(spies.onFocusRow).not.toHaveBeenCalled();
  });
});
