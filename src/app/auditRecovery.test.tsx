import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { setBackendApi } from '../lib/api';
import { createMockBackend } from '../lib/mockBackend';
import type { EntryResult, ExecutionResult } from '../lib/types';

beforeEach(() => localStorage.clear());

async function setup() {
  const api = createMockBackend();
  await api.saveSettings({ ...(await api.getSettings()), language: 'ko' });
  setBackendApi(api);
  return api;
}

function outcome(operationId: string, state: ExecutionResult['outcome']): ExecutionResult {
  return {
    operationId, batchId: operationId, outcome: state, applied: 0, unchanged: 0,
    skipped: state === 'rolledBack' ? 3 : 0, unresolved: state === 'recoveryRequired' ? 1 : 0,
  };
}

const missing: EntryResult = {
  entryId: 'entry', fileId: null, before: '원고.txt', after: '원고-최종.txt',
  displayParent: 'C:\\문서', status: 'unresolved', reason: 'sourceMissing', undoState: 'held',
  autoResolved: [], warnings: [],
};

async function addFolderForRun() {
  const toolbar = within(await screen.findByRole('toolbar', { name: '명령' }));
  const refresh = toolbar.getByRole('button', { name: '새로 고침' });
  await waitFor(() => expect(refresh.matches(':disabled')).toBe(false));
  fireEvent.click(toolbar.getByRole('button', { name: '폴더 추가' }));
  const label = await screen.findByText('3개 이름 바꾸기', {}, { timeout: 3000 });
  const button = label.closest('button')!;
  await waitFor(() => expect(button.matches(':disabled')).toBe(false));
  return button;
}

it('shows the blocked recovery file, folder and reason, allows a retry and closes the remaining recovery', async () => {
  const api = await setup();
  const open = api.openSession;
  let pending = true;
  vi.spyOn(api, 'openSession').mockImplementation(async (kind) => ({
    ...(await open(kind)), recoveryIds: pending ? ['unfinished'] : [],
  }));
  const rows = vi.spyOn(api, 'operationRows').mockResolvedValueOnce([{ ...missing, reason: null }]).mockResolvedValue([
    { ...missing, entryId: 'restored', before: '이미 복구된 파일.txt', status: 'skipped',
      undoState: 'ineligible', reason: 'rollback' },
    missing,
  ]);
  const progress = { operationId: 'unfinished', phase: 'recovering' as const, seq: 1, completed: 0, total: 2 };
  vi.spyOn(api, 'operationStatus')
    .mockResolvedValueOnce({ progress, result: null })
    .mockResolvedValue({ progress, result: outcome('unfinished', 'recoveryRequired') });
  const retry = vi.spyOn(api, 'recoverBatch').mockResolvedValue(outcome('unfinished', 'recoveryRequired'));
  const dismiss = vi.spyOn(api, 'dismissRecovery').mockImplementation(async () => { pending = false; });
  render(<App />);
  const end = await screen.findByRole('button', { name: '이 파일은 그대로 두고 끝내기' });
  await waitFor(() => expect(document.body.textContent).toContain(missing.before));
  expect(end.matches(':disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '복구 다시 시도' }));
  await waitFor(() => expect(retry).toHaveBeenCalledExactlyOnceWith('unfinished'));
  await waitFor(() => {
    expect(rows.mock.calls.some(([id]) => id === 'unfinished')).toBe(true);
    expect(document.body.textContent).toContain(missing.before);
    expect(document.body.textContent).toContain(missing.displayParent);
    expect(document.body.textContent).toContain('파일을 찾을 수 없습니다');
    expect(document.body.textContent).not.toContain('이미 복구된 파일.txt');
  });
  await waitFor(() => expect(end.matches(':disabled')).toBe(false));
  fireEvent.click(end);
  await waitFor(() => expect(dismiss).toHaveBeenCalledExactlyOnceWith('unfinished'));
  await waitFor(() => expect(screen.queryByRole('button', { name: '복구 다시 시도' })).toBeNull());
});

it.each(['startup', 'execution'])('offers to start a new history only on explicit request after %s corruption', async (source) => {
  const api = await setup();
  let corrupt = true;
  const open = api.openSession;
  if (source === 'startup') {
    vi.spyOn(api, 'openSession').mockImplementation(async (kind) => ({
      ...(await open(kind)), recoveryIds: corrupt ? ['__journal_corrupt__'] : [],
    }));
  } else {
    vi.spyOn(api, 'executeBatch').mockRejectedValueOnce({ code: 'journalUnavailable', params: {} });
  }
  const rows = vi.spyOn(api, 'operationRows');
  const recover = vi.spyOn(api, 'recoverBatch');
  const reset = vi.spyOn(api, 'resetJournal').mockImplementation(async () => { corrupt = false; });
  render(<App />);
  if (source === 'execution') fireEvent.click(await addFolderForRun());
  const button = await screen.findByRole('button', { name: '새 이력으로 시작' });
  expect(document.body.textContent).toContain('되돌리기 이력 파일이 손상되어 별도 백업했습니다.');
  expect(rows.mock.calls.some(([id]) => id === '__journal_corrupt__')).toBe(false);
  expect(recover).not.toHaveBeenCalled();
  expect(reset).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('button', { name: '새 이력으로 시작' })).toBeNull());
});

it.each(['rolledBack', 'recoveryRequired', 'cancelled'] as const)('reports %s and keeps the operation result after preview refresh', async (state) => {
  const api = await setup();
  const preview = vi.spyOn(api, 'previewBatch');
  const rows = vi.spyOn(api, 'operationRows').mockResolvedValue([{ ...missing, reason: 'locked' }]);
  const run = vi.spyOn(api, 'executeBatch').mockImplementation(async (_plan, id) => outcome(id, state));
  render(<App />);
  const button = await addFolderForRun();
  const initialPreviews = preview.mock.calls.length;
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(preview.mock.calls.length).toBeGreaterThan(initialPreviews));
  expect(rows.mock.calls.some(([id]) => id === run.mock.calls[0][1])).toBe(true);
  const banner = document.querySelector('.br-banner-slot')!;
  expect(banner.textContent).toMatch({ rolledBack: /원래대로/, recoveryRequired: /복구/, cancelled: /취소/ }[state]);
  expect(banner.textContent).not.toMatch(/0개 이름을 바꿨습니다/);
  expect(banner.textContent).toContain(missing.before);
  expect(banner.textContent).toContain('다른 프로그램이 파일을 쓰고 있습니다');
  expect(document.activeElement).not.toBe(document.body);
  expect(within(banner as HTMLElement).queryByTestId('banner-undo')).toBeNull();
});

it('reports an undo rollback with its own operation ID, filename and reason', async () => {
  const api = await setup();
  const rows = vi.spyOn(api, 'operationRows').mockResolvedValue([{ ...missing, reason: 'targetOccupied' }]);
  const undo = vi.spyOn(api, 'undoBatch').mockImplementation(async (batch, _check, id) => ({
    ...outcome(id, 'rolledBack'), batchId: batch,
  }));
  render(<App />);
  fireEvent.click(await addFolderForRun());
  const undoButton = await screen.findByTestId('banner-undo');
  await waitFor(() => expect(undoButton.matches(':disabled')).toBe(false));
  fireEvent.click(undoButton);
  await waitFor(() => {
    const banner = document.querySelector('.br-banner-slot')!;
    expect(banner.textContent).toMatch(/되돌리기.*실패/);
    expect(banner.textContent).toContain(missing.before);
    expect(banner.textContent).toContain('원래 이름을 다른 파일이 쓰고 있습니다');
    expect(banner.textContent).not.toContain('0개 이름을 원래대로 되돌렸습니다');
  });
  expect(rows.mock.calls.some(([id]) => id === undo.mock.calls[0][2])).toBe(true);
});
