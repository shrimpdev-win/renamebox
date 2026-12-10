import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { getCurrentWindow } from '@tauri-apps/api/window';
import App from '../App';
import { setBackendApi } from '../lib/api';
import { createMockBackend } from '../lib/mockBackend';
import type { ExecutionResult, Progress } from '../lib/types';

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }));

beforeEach(() => localStorage.clear());

async function setup() {
  const api = createMockBackend();
  await api.saveSettings({ ...(await api.getSettings()), language: 'ko' });
  setBackendApi(api);
  return api;
}

async function addFile() {
  const toolbar = within(await screen.findByRole('toolbar', { name: '명령' }));
  const refresh = toolbar.getByRole('button', { name: '새로 고침' });
  await waitFor(() => expect(refresh.matches(':disabled')).toBe(false));
  fireEvent.click(toolbar.getByRole('button', { name: '파일 추가' }));
  const run = (await screen.findByText('1개 이름 바꾸기', {}, { timeout: 3000 })).closest('button')!;
  await waitFor(() => expect(run.disabled).toBe(false));
  return run;
}

it('shows the file cap and skipped entries when the toolbar refresh returns', async () => {
  const api = await setup();
  const scan = api.rescanSession;
  const rescan = vi.spyOn(api, 'rescanSession').mockImplementation(async (...args) => ({
    ...(await scan(...args)), truncated: true,
    notices: [
      { displayPath: 'X:\\private', reason: 'unreadable' },
      { displayPath: 'X:\\junction', reason: 'reparse' },
    ],
  }));
  render(<App />);
  await addFile();
  fireEvent.click(screen.getByRole('button', { name: '새로 고침' }));
  await waitFor(() => {
    expect(document.body.textContent).toContain('최대 10,000개까지만 불러왔습니다');
    expect(document.body.textContent).toContain('건너뛴 항목 2개');
    expect(document.body.textContent).toContain('읽을 수 없는 항목');
    expect(document.body.textContent).toContain('연결된 폴더 또는 파일');
  });
  expect(rescan).toHaveBeenCalledTimes(1);
});

it('guides an empty replacement in its editor and previews again when the user enters a search term', async () => {
  await setup();
  render(<App />);
  const run = await addFile();
  fireEvent.change(screen.getByLabelText('규칙 더하기', { selector: 'select' }), { target: { value: 'replace' } });
  fireEvent.click(screen.getByRole('button', { name: '규칙 더하기' }));
  const field = await screen.findByLabelText('찾을 말');
  const hints = screen.getAllByText('찾을 말을 적어 주세요');
  expect(hints.every((hint) => !hint.closest('[role="alert"]'))).toBe(true);
  expect(screen.queryByText(/정규식이 올바르지 않습니다/)).toBeNull();
  fireEvent.change(field, { target: { value: '회의록' } });
  await waitFor(() => {
    expect(run.disabled).toBe(false);
    expect(run.textContent).toContain('1개 이름 바꾸기');
  }, { timeout: 3000 });
  expect(screen.queryByText('찾을 말을 적어 주세요')).toBeNull();
});

it('sends cancellation to the operation currently checking the files', async () => {
  const api = await setup();
  let report: ((event: Progress) => void) | undefined;
  api.onProgress = async (cb) => { report = cb; return () => {}; };
  let finish!: (result: ExecutionResult) => void;
  const run = vi.spyOn(api, 'executeBatch').mockImplementation((_plan, operationId) => {
    report?.({ operationId, seq: 1, phase: 'checking', completed: 0, total: 1 });
    return new Promise((resolve) => { finish = resolve; });
  });
  const cancel = vi.spyOn(api, 'cancelCheck').mockResolvedValue(true);
  vi.spyOn(api, 'operationRows').mockResolvedValue([]);
  render(<App />);
  const button = await addFile();
  await waitFor(() => expect(button.matches(':disabled')).toBe(false));
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('button', { name: '취소' }));
  const op = run.mock.calls[0][1];
  expect(cancel).toHaveBeenCalledExactlyOnceWith(op);
  await act(async () => finish({ operationId: op, batchId: op, outcome: 'cancelled',
    applied: 0, unchanged: 0, unresolved: 0, skipped: 0 }));
  expect(document.querySelector('.br-banner-slot')?.textContent).toMatch(/취소/);
});

it('keeps the edited snapshot under its chosen name before loading another preset', async () => {
  const api = await setup();
  const save = vi.spyOn(api, 'savePreset');
  const other = (await api.listPresets())[1];
  render(<App />);
  const format = await screen.findByLabelText('형식');
  fireEvent.change(format, { target: { value: 'YY-MM-DD' } });
  fireEvent.click(screen.getByRole('button', { name: other.name }));
  const prompt = await screen.findByRole('dialog', { name: '직접 고친 규칙이 있습니다' });
  for (const label of ['취소', '바꾸기', '저장 후 바꾸기']) expect(within(prompt).getByRole('button', { name: label })).toBeTruthy();
  fireEvent.click(within(prompt).getByRole('button', { name: '저장 후 바꾸기' }));
  const nameDialog = await screen.findByRole('dialog', { name: '내 프리셋 저장' });
  fireEvent.change(within(nameDialog).getByRole('textbox'), { target: { value: '월별 보관' } });
  fireEvent.click(within(nameDialog).getByRole('button', { name: '저장' }));
  await waitFor(() => {
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: other.name }).getAttribute('aria-pressed')).toBe('true');
  });
  expect(save.mock.calls[0][0]).toMatchObject({
    name: '월별 보관', rules: expect.arrayContaining([expect.objectContaining({ format: 'YY-MM-DD' })]),
  });
});

it('starts in an empty files session with one toolbar folder action and no sample controls', async () => {
  const api = await setup();
  const opened = vi.spyOn(api, 'openSession');
  render(<App />);
  await screen.findByText('파일이나 폴더를 여기에 끌어 놓으세요');
  const toolbar = within(screen.getByRole('toolbar', { name: '명령' }));
  await waitFor(() => expect(toolbar.getByRole('button', { name: '새로 고침' }).matches(':disabled')).toBe(false));
  expect(opened.mock.calls.length).toBeGreaterThan(0);
  expect(opened.mock.calls.every(([kind]) => kind === 'files')).toBe(true);
  for (const label of ['내가 넣은 파일', '체험할 파일', '샘플로 체험']) {
    expect(screen.queryAllByText(label)).toHaveLength(0);
    expect(screen.queryByLabelText(label)).toBeNull();
  }
  expect(screen.queryByLabelText('파일 묶음 고르기')).toBeNull();
  const folderButtons = screen.getAllByRole('button', { name: '폴더 추가' });
  expect(folderButtons).toHaveLength(1);
  expect(toolbar.getByRole('button', { name: '폴더 추가' })).toBe(folderButtons[0]);
  expect(screen.queryByRole('heading', { name: '내 프리셋' })).toBeNull();
  expect(screen.queryByText('저장한 프리셋이 없습니다.')).toBeNull();
});

it('removes a selected built-in preset and restores all nine defaults without changing custom presets', async () => {
  const api = await setup();
  const [first] = await api.listPresets();
  expect(first.id).toBe('P01');
  const custom = await api.savePreset({ ...first, id: '', builtIn: false, name: '월별 청구서' });
  const remove = vi.spyOn(api, 'deletePreset');
  const restore = vi.spyOn(api, 'restoreDefaultPresets');
  render(<App />);
  const initial = await screen.findByRole('button', { name: first.name });
  expect(initial.getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByRole('button', { name: '기본값 복원' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: first.name + ' 프리셋 지우기' }));
  const restoreButton = await screen.findByRole('button', { name: '기본값 복원' });
  expect(remove).toHaveBeenCalledExactlyOnceWith('P01');
  expect(screen.queryByRole('button', { name: first.name })).toBeNull();
  expect(await api.listPresets()).toContainEqual(custom);
  fireEvent.click(restoreButton);
  const restored = await screen.findByRole('button', { name: first.name });
  expect(restored.getAttribute('aria-pressed')).toBe('false');
  expect(restore).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: '기본값 복원' })).toBeNull();
  const presets = await api.listPresets();
  expect(presets.filter(p => p.builtIn)).toHaveLength(9);
  expect(presets.filter(p => !p.builtIn)).toEqual([custom]);
  expect(screen.getByRole('button', { name: custom.name })).toBeTruthy();
});

it('lets the native caption close the window while settings, history or a pending confirmation is open', async () => {
  const api = await setup();
  const presets = await api.listPresets();
  const guards = new Set<(event: { preventDefault: () => void }) => void>();
  const closed = vi.fn();
  const windowApi = {
    setTitle: async () => {}, isMaximized: async () => false,
    onResized: async () => () => {}, onDragDropEvent: async () => () => {},
    onCloseRequested: async (cb: (event: { preventDefault: () => void }) => void) => {
      guards.add(cb);
      return () => guards.delete(cb);
    },
    close: async () => {
      const prevented = vi.fn();
      guards.forEach((guard) => guard({ preventDefault: prevented }));
      if (!prevented.mock.calls.length) closed();
    },
  };
  vi.mocked(getCurrentWindow).mockReturnValue(windowApi as unknown as ReturnType<typeof getCurrentWindow>);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => 'ko' });
  try {
    render(<App />);
    const format = await screen.findByLabelText('형식');
    const caption = within(screen.getByRole('banner')).getByRole('button', { name: '닫기' });
    for (const label of ['환경설정', '작업 기록']) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const modal = await screen.findByRole('dialog', { name: label });
      fireEvent.click(caption);
      fireEvent.keyDown(modal, { key: 'Escape' });
    }
    fireEvent.change(format, { target: { value: 'YY-MM-DD' } });
    fireEvent.click(screen.getByRole('button', { name: presets[1].name }));
    const confirm = await screen.findByRole('dialog', { name: '직접 고친 규칙이 있습니다' });
    fireEvent.click(caption);
    expect(closed).toHaveBeenCalledTimes(3);
    fireEvent.click(within(confirm).getByRole('button', { name: '취소' }));
  } finally {
    vi.unstubAllGlobals();
  }
});
