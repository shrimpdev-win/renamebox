import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { getBackendApi, setBackendApi } from '../lib/api';
import { createMockBackend } from '../lib/mockBackend';
import { useRenamerStore } from './store/useRenamerStore';

beforeEach(() => {
  localStorage.clear();
  setBackendApi(createMockBackend());
});

it('allows only the plan whose rows have actually been displayed', async () => {
  const run = vi.spyOn(getBackendApi(), 'executeBatch');
  const { result } = renderHook(useRenamerStore);
  await waitFor(() => expect(result.current.data?.session.kind).toBe('files'));
  await act(() => result.current.pick('files'));
  await waitFor(() => expect(result.current.plan?.totals.changed).toBeGreaterThan(0));
  await act(() => result.current.execute());
  expect(run).not.toHaveBeenCalled();
  act(() => result.current.setShownPlanId(result.current.plan!.planId));
  await act(() => result.current.execute());
  expect(run).toHaveBeenCalledTimes(1);
});

it('consumes a queued native intake on the initial files session', async () => {
  const api = getBackendApi();
  const files = await api.openSession('files');
  const token = await api.pickPaths(files.sessionId, 'files');
  const scan = vi.spyOn(api, 'scanPaths');
  const { result } = renderHook(useRenamerStore);
  await waitFor(() => expect(result.current.data?.files.length).toBeGreaterThan(0));
  expect(result.current.data?.session.kind).toBe('files');
  expect(scan).toHaveBeenCalledExactlyOnceWith(files.sessionId, token, false);
});

it('opens only the empty files session and retains the current history after picker cancellation', async () => {
  const api = getBackendApi();
  const opened = vi.spyOn(api, 'openSession');
  const { result } = renderHook(useRenamerStore);
  await waitFor(() => expect(result.current.data?.files).toEqual([]));
  expect(opened.mock.calls).toEqual([['files']]);
  await act(() => result.current.pick('folder'));
  await waitFor(() => expect(result.current.plan?.totals.changed).toBeGreaterThan(0));
  act(() => result.current.setShownPlanId(result.current.plan!.planId));
  await act(() => result.current.execute());
  const real = result.current.history[0];
  expect(real).toBeDefined();
  const files = result.current.data!.files;
  vi.spyOn(api, 'pickPaths').mockResolvedValueOnce(null);
  await act(() => result.current.pick('files'));
  expect(result.current.data!.files).toEqual(files);
  expect(result.current.history[0]).toEqual(real);
  expect(opened.mock.calls.every(([kind]) => kind === 'files')).toBe(true);
});

it.each([false, true])('keeps the draft when hiding/restoring its preset (catalog refresh fails: %s)', async (failRefresh) => {
  const { result } = renderHook(useRenamerStore);
  await waitFor(() => expect(result.current.data?.session.kind).toBe('files'));
  const originalRules = result.current.rules;
  expect(result.current.presetId).toBe('P01');
  if (failRefresh) vi.spyOn(getBackendApi(), 'listPresets').mockRejectedValueOnce({ code: 'io', params: {} });
  await act(() => result.current.deletePreset('P01'));
  expect(result.current.presetId).toBe('');
  expect(result.current.presets).toHaveLength(8);
  expect(result.current.presets.some((p) => p.id === 'P01')).toBe(false);
  await act(() => result.current.restoreDefaultPresets());
  expect(result.current.presets).toHaveLength(9);
  expect(result.current.presets[0].id).toBe('P01');
  expect(result.current.rules).toEqual(originalRules);
  expect(result.current.presetId).toBe('');
});
