import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { setBackendApi } from '../lib/api';
import { applyLanguage, t } from '../lib/i18n';
import type { RenameRule } from '../lib/types';
import { RuleInspector } from './components/RuleInspector';
import { newRule } from './components/ruleFields';
import { createMockBackend } from '../lib/mockBackend';

beforeEach(() => localStorage.clear());

it('edits rule fields and reorders only when the pointer drop is committed', () => {
  applyLanguage('ko');
  const initial = [newRule('date'), newRule('sequence'), newRule('insert')];
  const updates = vi.fn();
  function Editor() {
    const [rules, setRules] = useState(initial);
    return (
      <RuleInspector
        rules={rules}
        disabled={false}
        onChange={(next) => {
          updates(next);
          setRules(next);
        }}
      />
    );
  }
  render(<Editor />);
  const list = screen.getByRole('list', { name: t('규칙') });
  const rows = () => within(list).getAllByRole('listitem');
  const types = () => updates.mock.lastCall?.[0].map((rule: RenameRule) => rule.type);
  expect(
    within(screen.getByLabelText(t('규칙 더하기'), { selector: 'select' })).getAllByRole('option'),
  ).toHaveLength(15);
  fireEvent.change(screen.getByLabelText(t('형식')), { target: { value: 'YYMMDD' } });
  expect(updates.mock.lastCall?.[0][0].format).toBe('YYMMDD');
  fireEvent.keyDown(within(rows()[0]).getByRole('button', { name: /날짜 붙이기.*오늘/ }), {
    key: 'ArrowDown',
    altKey: true,
  });
  expect(types()).toEqual(['sequence', 'date', 'insert']);
  const handle = within(rows()[1]).getByRole('button', { name: t('규칙이나 줄의 순서 바꾸기') });
  Object.defineProperty(handle, 'setPointerCapture', { configurable: true, value: () => {} });
  const rect = (y: number, height: number) => new DOMRect(0, y, 240, height);
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(rect(0, 90));
  rows().forEach((row, i) => vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(rect(i * 30, 30)));
  const start = { pointerId: 1, isPrimary: true, button: 0, clientX: 10, clientY: 40 };
  const end = { ...start, clientY: 75 };
  const beforeDrag = updates.mock.calls.length;
  fireEvent.pointerDown(handle, start);
  fireEvent.pointerMove(handle, end);
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.pointerUp(handle, end);
  expect(updates).toHaveBeenCalledTimes(beforeDrag);
  fireEvent.pointerDown(handle, start);
  fireEvent.pointerMove(handle, end);
  fireEvent.pointerUp(handle, end);
  expect(types()).toEqual(['sequence', 'insert', 'date']);
});

async function boot(withFolder = true) {
  const api = createMockBackend();
  await api.saveSettings({ ...(await api.getSettings()), language: 'ko' });
  const preview = vi.spyOn(api, 'previewBatch');
  setBackendApi(api);
  render(<App />);
  const toolbar = within(await screen.findByRole('toolbar', { name: '명령' }));
  const refresh = toolbar.getByRole('button', { name: '새로 고침' });
  await waitFor(() => expect(refresh.matches(':disabled')).toBe(false));
  if (withFolder) {
    fireEvent.click(toolbar.getByRole('button', { name: '폴더 추가' }));
    const run = await screen.findByText('3개 이름 바꾸기');
    await waitFor(() => expect(run.closest('button')!.disabled).toBe(false));
  }
  return { api, preview };
}

function shortcut(key: string, modifiers: KeyboardEventInit = {}) {
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ctrlKey: true, ...modifiers });
}

it('sends the selection again only after an input target changes', async () => {
  const { api, preview } = await boot();
  const selection = vi.spyOn(api, 'syncSelection');
  const table = vi.spyOn(api, 'previewRows');
  const firstRequest = preview.mock.calls.at(-1)?.[3];
  fireEvent.change(screen.getByLabelText(t('형식')), { target: { value: 'YYMMDD' } });
  await waitFor(() =>
    expect(preview.mock.calls.at(-1)?.[4]).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'date', format: 'YYMMDD' })]),
    ),
  );
  expect(preview.mock.calls.at(-1)?.[3]).not.toBe(firstRequest);
  expect(selection).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(t('목록에서 찾기')), { target: { value: '견적서' } });
  await waitFor(() => expect(table.mock.calls.some((call) => call[3] === '견적서')).toBe(true));
  expect(selection).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(t('이름으로 대상 거르기')), { target: { value: '견적서' } });
  await waitFor(() => expect(selection).toHaveBeenCalledTimes(1));
  expect(selection.mock.calls[0][2]).toHaveLength(1);
});

it('applies each of the nine built-in presets to the added folder preview', async () => {
  const { api, preview } = await boot();
  const presets = (await api.listPresets()).filter((preset) => preset.builtIn);
  expect(presets.map((p) => p.id)).toEqual(['P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08', 'P09']);
  for (const preset of presets) {
    preview.mockClear();
    fireEvent.click(screen.getByRole('button', { name: preset.name }));
    for (const rule of preset.rules.filter((rule) => rule.type === 'fixedDate')) {
      const confirm = await screen.findByRole('dialog');
      expect(confirm.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe(rule.date);
      fireEvent.click(within(confirm).getByRole('button', { name: t('확인') }));
    }
    await waitFor(() => expect(preview.mock.calls.at(-1)?.[4]).toEqual(preset.rules));
  }
}, 15_000);

it('adds a folder using the keyboard and reloads its contents when recursion changes', async () => {
  const { api } = await boot(false);
  const addFolders = vi.spyOn(api, 'addFolders');
  const rescan = vi.spyOn(api, 'rescanSession');
  shortcut('O', { shiftKey: true });
  await waitFor(() => expect(addFolders).toHaveBeenCalled());
  const scan = await addFolders.mock.results[0].value;
  expect(scan.count).toBeGreaterThan(0);
  expect(addFolders.mock.calls[0][2]).toBe(false);
  const include = (await screen.findAllByLabelText(t('하위 폴더 포함')))[0];
  await waitFor(() => expect(include.hasAttribute('disabled')).toBe(false));
  fireEvent.click(include);
  await waitFor(() => expect(rescan.mock.calls.at(-1)?.[1]).toBe(true));
  expect((await rescan.mock.results.at(-1)!.value).count).toBeGreaterThan(scan.count);
});

it('persists all conflict policies and updates the visible UI in four languages', async () => {
  const { api } = await boot();
  const settings = await api.getSettings();
  expect(settings.conflictPolicy).toBe('autoResolve');
  shortcut(',');
  const dialog = await screen.findByRole('dialog');
  const policy = within(dialog).getByLabelText(t('이름에 문제가 있을 때'));
  for (const value of ['block', 'skipErrors', 'autoResolve'] as const) {
    fireEvent.change(policy, { target: { value } });
    await waitFor(async () => expect((await api.getSettings()).conflictPolicy).toBe(value));
  }
  for (const [value, lang] of [
    ['en', 'en'],
    ['ja', 'ja'],
    ['zh', 'zh-CN'],
    ['ko', 'ko'],
  ]) {
    fireEvent.change(within(dialog).getByLabelText(t('언어')), { target: { value } });
    await waitFor(() => expect(document.documentElement.lang).toBe(lang));
    expect(within(dialog).getByText(t('환경설정'))).toBeTruthy();
    expect((await api.getSettings()).language).toBe(value);
  }
});

it('keeps the completion banner above Run and only undoes on a deliberate action', async () => {
  const { api } = await boot();
  const run = vi.spyOn(api, 'executeBatch');
  const undo = vi.spyOn(api, 'undoBatch');
  const readNames = async () => {
    const fresh = await api.openSession('files');
    return (await api.listFiles(fresh.sessionId, fresh.revision, 0, 256)).map((f) => f.name);
  };
  const originals = await readNames();
  const execute = await screen.findByRole('button', { name: /[1-9]\d*개 이름 바꾸기/ });
  await waitFor(() => expect(execute.matches(':disabled')).toBe(false));
  execute.focus();
  fireEvent.click(execute);
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  const undoButton = await screen.findByTestId('banner-undo');
  const banner = undoButton.closest('.br-banner-slot')!;
  expect(banner.compareDocumentPosition(execute) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.activeElement).not.toBe(undoButton);
  fireEvent.keyDown(document.activeElement ?? execute, { key: 'Enter', repeat: true });
  fireEvent.keyDown(document.activeElement ?? execute, { key: 'Enter', ctrlKey: true, repeat: true });
  expect(run).toHaveBeenCalledTimes(1);
  expect(undo).not.toHaveBeenCalled();
  expect(await readNames()).not.toEqual(originals);
  fireEvent.click(undoButton);
  await waitFor(() => expect(undo).toHaveBeenCalledTimes(1));
  await waitFor(async () => expect(await readNames()).toEqual(originals));
});

it('preserves edited rules when the user declines restoring a batch snapshot', async () => {
  const { api } = await boot();
  const execute = await screen.findByRole('button', { name: /[1-9]\d*개 이름 바꾸기/ });
  await waitFor(() => expect(execute.matches(':disabled')).toBe(false));
  fireEvent.click(execute);
  const undo = await screen.findByTestId('banner-undo');
  const format = screen.getByLabelText<HTMLInputElement>(t('형식'));
  await waitFor(() => expect(format.matches(':disabled')).toBe(false));
  fireEvent.change(format, { target: { value: 'YY-MM-DD' } });
  fireEvent.click(undo);
  const confirm = await screen.findByRole('dialog', { name: t('직접 고친 규칙이 있습니다') });
  fireEvent.click(within(confirm).getByRole('button', { name: t('취소') }));
  expect(screen.getByLabelText<HTMLInputElement>(t('형식')).value).toBe('YY-MM-DD');
  expect((await api.listHistory())[0].remaining).toBe(0);
});
