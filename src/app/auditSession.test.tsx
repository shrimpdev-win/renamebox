import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { setBackendApi } from '../lib/api';
import { createMockBackend } from '../lib/mockBackend';
import { snapshotKey, type Snapshot } from './mock/sessionJournal';
import { useRenamerStore } from './store/useRenamerStore';

beforeEach(() => localStorage.clear());

it.each(['conflict', 'stalePlan'])('rescans after %s and requires approval of the newly resolved name', async (code) => {
  const api = createMockBackend();
  setBackendApi(api);
  await api.saveSettings({ ...(await api.getSettings()), language: 'ko' });
  const session = await api.openSession('files');
  await api.pickPaths(session.sessionId, 'files');
  const { result } = renderHook(useRenamerStore);
  await waitFor(() => expect(result.current.plan?.totals.changed).toBe(1));
  const first = result.current.plan!;
  const [row] = (await api.previewRows(first.planId, null, null, null, false, 0, 1)).rows;

  // Another application creates the exact target after the original preview is visible.
  const disk: Snapshot = JSON.parse(localStorage.getItem(snapshotKey)!);
  const original = disk.disks.files.find((file) => file.id === row.fileId)!;
  disk.disks.files.push({ ...original, id: 'external-occupant', name: row.after! });
  localStorage.setItem(snapshotKey, JSON.stringify(disk));
  const run = vi.spyOn(api, 'executeBatch').mockRejectedValueOnce({ code, params: {} });
  const rescan = vi.spyOn(api, 'rescanSession');
  act(() => result.current.setShownPlanId(first.planId));
  await act(() => result.current.execute());
  await waitFor(() => expect(result.current.plan?.totals.autoResolved).toBe(1));
  const updated = result.current.plan!;
  expect(rescan).toHaveBeenCalledTimes(1);
  expect(updated.planId).not.toBe(first.planId);
  const [resolved] = (await api.previewRows(updated.planId, null, null, null, false, 0, 1)).rows;
  expect(resolved.after).toContain('(2)');
  expect(result.current.error).toBeTruthy();
  await act(() => result.current.execute());
  expect(run).toHaveBeenCalledTimes(1);
  act(() => result.current.setShownPlanId(updated.planId));
  await act(() => result.current.execute());
  expect(run.mock.calls.map(([id]) => id)).toEqual([first.planId, updated.planId]);
});

it('opens a working session with nine built-ins when settings, presets and history all fail', async () => {
  const api = createMockBackend();
  setBackendApi(api);
  const open = vi.spyOn(api, 'openSession');
  for (const read of ['getSettings', 'listPresets', 'listHistory'] as const) {
    vi.spyOn(api, read).mockRejectedValue({ code: 'io', params: {} });
  }
  const { result } = renderHook(useRenamerStore);
  await waitFor(() => expect(result.current.data?.files).toEqual([]));
  expect(open).toHaveBeenCalledExactlyOnceWith('files');
  expect(result.current.presets.filter((p) => p.builtIn)).toHaveLength(9);
  expect(result.current.history).toEqual([]);
  expect(result.current.notice).toBeTruthy();
  await act(() => result.current.pick('folder'));
  await waitFor(() => expect(result.current.data?.session.kind).toBe('files'));
  expect(result.current.data?.files.length).toBeGreaterThan(0);
});

it('loads a child folder on recursive scan and uses it as the execution filter', async () => {
  const api = createMockBackend();
  setBackendApi(api);
  const list = vi.spyOn(api, 'listFolders');
  const { result } = renderHook(useRenamerStore);
  await waitFor(() => expect(result.current.data?.session.kind).toBe('files'));
  await act(() => result.current.pick('folder'));
  await act(() => result.current.saveSettings({ includeSubfolders: true }));
  const child = result.current.data!.folders.find((node) => node.parentId);
  expect(child).toBeDefined();
  expect(list.mock.calls.some((call) => call[2] === child!.parentId)).toBe(true);
  act(() => result.current.setFolder(child!.id));
  expect(result.current.targets).toHaveLength(child!.fileCount);
  expect(result.current.targets.every((file) => file.folderIds.includes(child!.id))).toBe(true);
  await act(() => result.current.saveSettings({ includeSubfolders: false }));
  expect(result.current.folder).toBe('');
  expect(result.current.targets).toHaveLength(result.current.data!.files.length);
});

it('coalesces the completion event and rescan event into one read of the final revision', async () => {
  const api = createMockBackend();
  setBackendApi(api);
  const { result } = renderHook(useRenamerStore);
  await waitFor(() => expect(result.current.data?.session.kind).toBe('files'));
  await act(() => result.current.pick('files'));
  await waitFor(() => expect(result.current.plan?.totals.changed).toBe(1));
  const load = vi.spyOn(api, 'listFiles');
  act(() => result.current.setShownPlanId(result.current.plan!.planId));
  await act(() => result.current.execute());
  await waitFor(() => expect(result.current.plan?.ready).toBe(true));
  expect(result.current.error).toBeNull();
  expect(load.mock.calls.map((call) => call[1])).toEqual([result.current.data!.session.revision]);
  expect(result.current.plan!.revision).toBe(result.current.data!.session.revision);
});
