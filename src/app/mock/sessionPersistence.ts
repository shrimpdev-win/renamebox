import type { AppSettings } from '../../lib/types';
import { freshSnapshot, type Snapshot } from './sessionJournal';
import { builtInPresets } from './catalog';

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function restoreSettings(value: unknown): AppSettings {
  const defaults = freshSnapshot().settings;
  if (!object(value)) return defaults;
  return {
    schemaVersion: 1,
    theme: value.theme === 'light' || value.theme === 'dark' ? value.theme : defaults.theme,
    language:
      value.language === 'ko' || value.language === 'en' || value.language === 'zh' || value.language === 'ja'
        ? value.language
        : defaults.language,
    includeSubfolders:
      typeof value.includeSubfolders === 'boolean' ? value.includeSubfolders : defaults.includeSubfolders,
    conflictPolicy:
      value.conflictPolicy === 'block' || value.conflictPolicy === 'skipErrors'
        ? value.conflictPolicy
        : defaults.conflictPolicy,
  };
}

function validRow(value: unknown) {
  return (
    object(value) &&
    typeof value.entryId === 'string' &&
    typeof value.displayParent === 'string' &&
    typeof value.before === 'string' &&
    (typeof value.after === 'string' || value.after === null) &&
    Array.isArray(value.warnings) &&
    Array.isArray(value.autoResolved)
  );
}

export function restoreSnapshot(raw: string | null, current: Snapshot) {
  const next = freshSnapshot();
  let corrupt = false;
  let damagedPresets = false;
  if (raw !== null) {
    let data: Partial<Snapshot> = {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (object(parsed)) data = parsed;
    } catch {
      // Keep the original bytes until an explicit journal reset.
    }
    if (
      Array.isArray(data.disks?.files) &&
      data.disks.files.every(
        (f) =>
          object(f) &&
          typeof f.id === 'string' &&
          typeof f.name === 'string' &&
          typeof f.displayParent === 'string' &&
          Array.isArray(f.folderIds),
      )
    ) {
      next.disks.files = data.disks.files;
    }
    next.settings = restoreSettings(data.settings);
    if (Array.isArray(data.presets)) {
      next.presets = data.presets.filter(
        (p) =>
          object(p) &&
          typeof p.id === 'string' &&
          typeof p.name === 'string' &&
          object(p.sort) &&
          Array.isArray(p.rules) &&
          p.rules.every((r) => object(r) && typeof r.id === 'string' && typeof r.type === 'string'),
      );
      damagedPresets = data.presets.length !== next.presets.length;
    } else damagedPresets = true;
    if (Array.isArray(data.hiddenBuiltIns)) {
      const known = new Set(builtInPresets().map((preset) => preset.id));
      next.hiddenBuiltIns = [...new Set(data.hiddenBuiltIns.filter((id) => known.has(id)))];
      if (data.hiddenBuiltIns.some((id) => !known.has(id))) damagedPresets = true;
    } else if (data.hiddenBuiltIns !== undefined) {
      damagedPresets = true;
    }
    if (
      data.version === 1 &&
      Array.isArray(data.history) &&
      Array.isArray(data.operations) &&
      data.history.every(
        (b) =>
          object(b) &&
          b.kind === 'files' &&
          object(b.summary) &&
          typeof b.summary.batchId === 'string' &&
          Array.isArray(b.summary.rulesSnapshot) &&
          Array.isArray(b.summary.displayParents) &&
          Array.isArray(b.rows) &&
          b.rows.every(validRow),
      ) &&
      data.operations.every(
        (o) =>
          object(o) &&
          o.kind === 'files' &&
          typeof o.signature === 'string' &&
          object(o.progress) &&
          object(o.result) &&
          typeof o.result.operationId === 'string' &&
          typeof o.result.batchId === 'string' &&
          Array.isArray(o.rows) &&
          o.rows.every(validRow),
      )
    ) {
      const pending = new Set(
        data.operations
          .filter((op) => op.result.outcome === 'recoveryRequired')
          .map((op) => op.result.batchId),
      );
      if (
        data.history.some(
          (batch) =>
            (batch.summary.state === 'inProgress' || batch.summary.state === 'recoveryRequired') &&
            !pending.has(batch.summary.batchId),
        )
      ) {
        // A pending batch without its operation cannot be recovered without guessing its direction.
        corrupt = true;
      } else {
        next.history = data.history;
        next.operations = data.operations;
      }
    } else corrupt = true;
  }
  next.disks.sample = current.disks.sample;
  next.history.push(...current.history.filter((b) => b.kind === 'sample'));
  next.operations.push(...current.operations.filter((o) => o.kind === 'sample'));
  return { next, corrupt, damagedPresets };
}
