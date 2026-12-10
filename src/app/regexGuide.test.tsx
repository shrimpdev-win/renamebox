import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { setBackendApi } from '../lib/api';
import { createMockBackend } from '../lib/mockBackend';
import { applyRegexExample, regexExamples } from './components/regexExamples';
import { freshSnapshot, snapshotKey } from './mock/sessionJournal';

beforeEach(() => localStorage.clear());

it.each(regexExamples)('previews $before as $after through the files session', async (example) => {
  const snapshot = freshSnapshot();
  const file = { ...snapshot.disks.files[0], name: example.before };
  snapshot.disks.files = [file];
  localStorage.setItem(snapshotKey, JSON.stringify(snapshot));
  const api = createMockBackend();
  const { sessionId } = await api.openSession('files');
  const intake = await api.pickPaths(sessionId, 'folder');
  expect(intake).toBeTruthy();
  const { revision } = await api.addFolders(sessionId, intake!, false);
  const { selectionRevision } = await api.syncSelection(sessionId, revision, [file.id]);
  const rule = applyRegexExample(example, 'replace');
  const plan = await api.previewBatch(sessionId, revision, selectionRevision, 'preview', [rule], 'block');
  const { rows } = await api.previewRows(plan.planId, null, null, null, false, 0, 2);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ before: example.before, after: example.after, status: 'changed', autoResolved: [] });
});

it('applies from Help, then replaces and re-enables the selected rule after a run', async () => {
  const api = createMockBackend();
  await api.saveSettings({ ...(await api.getSettings()), language: 'ko' });
  const preview = vi.spyOn(api, 'previewBatch');
  setBackendApi(api);
  render(<App />);
  const toolbar = within(await screen.findByRole('toolbar'));
  await waitFor(() => expect(toolbar.getByRole('button', { name: '새로 고침' }).matches(':disabled')).toBe(false));
  fireEvent.click(toolbar.getByRole('button', { name: '폴더 추가' }));
  const grid = within(screen.getByRole('grid', { name: '파일 이름 미리보기' }));
  await grid.findAllByTitle('회의록.pdf');
  const editor = within(screen.getByRole('complementary', { name: '규칙과 파일 정보' }));
  const rules = editor.getByRole('list', { name: '규칙' });
  const initialRuleCount = within(rules).getAllByRole('listitem').length;
  for (let i = 0; i < initialRuleCount; i++) {
    fireEvent.click(editor.getByRole('button', { name: '이 규칙 지우기' }));
  }

  fireEvent.click(screen.getByRole('menuitem', { name: '도움말' }));
  fireEvent.click(screen.getByRole('menuitem', { name: '정규식 예시·가이드' }));
  const dialog = within(await screen.findByRole('dialog', { name: '정규식 예시·가이드' }));
  expect(dialog.getAllByRole('button', { name: '바로 적용' })).toHaveLength(10);
  expect(within(dialog.getByRole('table', { name: '자주 쓰는 정규식 기호' })).getAllByRole('row')).toHaveLength(8);
  const versionExample = dialog.getByRole('heading', { name: '버전 꼬리표 통일' }).closest('li')!;
  fireEvent.click(within(versionExample).getByRole('button', { name: '바로 적용' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(editor.getByRole('switch', { name: '정규식' }).getAttribute('aria-checked')).toBe('true');
  expect(within(rules).getAllByRole('listitem')).toHaveLength(1);
  await grid.findAllByTitle('견적서_v03.pdf');
  const id = preview.mock.lastCall![4][0].id;
  const main = within(screen.getByRole('main'));
  const run = main.getByRole('button', { name: '1개 이름 바꾸기' });
  await waitFor(() => expect(run.matches(':disabled')).toBe(false));
  fireEvent.click(run);
  await main.findByRole('button', { name: '규칙 다시 켜기' });
  const enabled = editor.getByRole('switch', { name: '단어 바꾸기 켜기' });
  await waitFor(() => expect(enabled.matches(':disabled')).toBe(false));
  fireEvent.click(enabled);
  fireEvent.click(editor.getByRole('button', { name: '정규식 예시' }));
  const secondDialog = within(screen.getByRole('dialog'));
  const replaceExample = secondDialog.getByRole('heading', { name: '밑줄 앞뒤의 단어 바꾸기' }).closest('li')!;
  fireEvent.click(within(replaceExample).getByRole('button', { name: '바로 적용' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await grid.findAllByTitle('v03_견적서.pdf');
  expect(preview.mock.lastCall![4]).toEqual([applyRegexExample(regexExamples[2], id)]);
  expect(within(rules).getAllByRole('listitem')).toHaveLength(1);
}, 15_000);
