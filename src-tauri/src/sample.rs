use crate::{
    model::*,
    state::{Plan, R, Session, error, id},
};
use std::collections::{HashMap, HashSet, VecDeque};

struct Batch {
    record: UndoBatchRecord,
    rows: Vec<EntryResult>,
}
#[derive(Default)]
pub struct SampleHistory {
    batches: VecDeque<Batch>,
    ops: HashMap<Id, (String, ExecutionResult, Vec<EntryResult>)>,
}
impl SampleHistory {
    pub fn contains(&self, batch: &str) -> bool {
        self.batches.iter().any(|b| b.record.batch_id == batch)
    }
    pub fn list(&self) -> Vec<UndoBatchRecord> {
        self.batches.iter().map(|b| b.record.clone()).collect()
    }
    pub fn rows(&self, batch: &str) -> R<Vec<EntryResult>> {
        self.batches
            .iter()
            .find(|b| b.record.batch_id == batch)
            .map(|b| b.rows.clone())
            .ok_or_else(|| error(ErrorCode::NotFound))
    }
    pub fn op(&self, key: &str) -> Option<(&str, &ExecutionResult, &[EntryResult])> {
        self.ops
            .get(key)
            .map(|(k, r, v)| (k.as_str(), r, v.as_slice()))
    }
    pub fn execute(
        &mut self,
        s: &mut Session,
        p: &Plan,
        op: &str,
        key: &str,
    ) -> R<ExecutionResult> {
        let batch_id = id();
        let mut parents = vec![];
        let mut rows = vec![];
        let mut count = 0;
        let mut names = HashMap::new();
        for (f, r) in p.entries() {
            if !parents.contains(&f.display_parent) {
                parents.push(f.display_parent.clone());
            }
            let status = match r.status {
                PreviewStatus::Changed => {
                    count += 1;
                    names.insert(
                        f.id.clone(),
                        r.after
                            .clone()
                            .ok_or_else(|| error(ErrorCode::InvalidInput))?,
                    );
                    EntryStatus::Applied
                }
                PreviewStatus::Unchanged => EntryStatus::Unchanged,
                _ => EntryStatus::Skipped,
            };
            rows.push(EntryResult {
                entry_id: id(),
                file_id: Some(f.id.clone()),
                before: f.name.clone(),
                after: r.after.clone(),
                display_parent: f.display_parent.clone(),
                warnings: r.warnings.clone(),
                auto_resolved: r.auto_resolved.clone(),
                status,
                undo_state: if status == EntryStatus::Applied {
                    UndoState::Eligible
                } else {
                    UndoState::Ineligible
                },
                reason: r.conflicts.first().copied().map(Into::into),
            });
        }
        for f in &mut s.catalog.files {
            if let Some(name) = names.remove(&f.id) {
                f.name = name;
            }
        }
        s.plan = None;
        s.catalog.result.revision += 1;
        let now = chrono::Utc::now().timestamp_millis();
        let result = ExecutionResult {
            operation_id: op.into(),
            batch_id: batch_id.clone(),
            outcome: Outcome::Succeeded,
            applied: count,
            unchanged: p.header.totals.unchanged,
            skipped: p.header.totals.skipped + p.header.totals.blocked,
            unresolved: 0,
        };
        self.batches.push_front(Batch {
            record: UndoBatchRecord {
                batch_id,
                display_parents: parents,
                rules_snapshot: p.rules.clone(),
                started_at_ms: now,
                completed_at_ms: Some(now),
                state: BatchState::Completed,
                applied: count,
                undone: 0,
                remaining: count,
            },
            rows: rows.clone(),
        });
        if self.batches.len() > 50 {
            self.batches.pop_back();
        }
        self.ops
            .insert(op.into(), (key.into(), result.clone(), rows));
        Ok(result)
    }
    pub fn inspect(&self, batch: &str, s: &Session) -> R<(UndoInspection, Vec<EntryResult>)> {
        let mut rows = self.rows(batch)?;
        let later: HashSet<_> = self
            .batches
            .iter()
            .take_while(|b| b.record.batch_id != batch)
            .flat_map(|b| b.rows.iter())
            .filter(|e| e.status == EntryStatus::Applied && e.undo_state != UndoState::Undone)
            .filter_map(|e| e.file_id.as_ref())
            .collect();
        let fold = |v: &str| {
            use unicode_normalization::UnicodeNormalization;
            v.nfc().collect::<String>().to_lowercase()
        };
        let owners: HashMap<_, _> = s
            .catalog
            .files
            .iter()
            .map(|f| ((f.display_parent.clone(), fold(&f.name)), &f.id))
            .collect();
        for e in &mut rows {
            if e.undo_state != UndoState::Eligible {
                continue;
            }
            let owner = owners.get(&(
                e.display_parent.clone(),
                fold(e.after.as_deref().unwrap_or_default()),
            ));
            let reason = if e.file_id.as_ref().is_some_and(|f| later.contains(f)) {
                Some(EntryReason::LaterBatch)
            } else if owner.copied() != e.file_id.as_ref() {
                Some(EntryReason::SourceMissing)
            } else {
                None
            };
            if reason.is_some() {
                e.undo_state = UndoState::Held;
                e.reason = reason;
            }
        }
        loop {
            let moving: HashSet<_> = rows
                .iter()
                .filter(|e| e.undo_state == UndoState::Eligible)
                .filter_map(|e| e.file_id.clone())
                .collect();
            let mut changed = false;
            for e in &mut rows {
                if e.undo_state == UndoState::Eligible
                    && owners
                        .get(&(e.display_parent.clone(), fold(&e.before)))
                        .is_some_and(|id| !moving.contains(*id))
                {
                    e.undo_state = UndoState::Held;
                    e.reason = Some(EntryReason::TargetOccupied);
                    changed = true;
                }
            }
            if !changed {
                break;
            }
        }
        Ok((
            UndoInspection {
                check_id: id(),
                eligible: rows
                    .iter()
                    .filter(|r| r.undo_state == UndoState::Eligible)
                    .count() as u32,
                held: rows
                    .iter()
                    .filter(|r| r.undo_state == UndoState::Held)
                    .count() as u32,
                warnings: vec![],
            },
            rows,
        ))
    }
    pub fn undo(
        &mut self,
        s: &mut Session,
        batch: &str,
        op: &str,
        approved: &[EntryResult],
        scope: UndoScope,
        key: &str,
    ) -> R<ExecutionResult> {
        let (check, rows) = self.inspect(batch, s)?;
        if check.eligible == 0 || (scope == UndoScope::All && check.held > 0) {
            return Err(error(ErrorCode::Conflict));
        }
        let chosen: HashSet<_> = approved
            .iter()
            .filter(|r| r.undo_state == UndoState::Eligible)
            .map(|r| &r.entry_id)
            .collect();
        if rows
            .iter()
            .any(|r| chosen.contains(&r.entry_id) != (r.undo_state == UndoState::Eligible))
        {
            return Err(error(ErrorCode::StalePlan));
        }
        let b = self
            .batches
            .iter_mut()
            .find(|b| b.record.batch_id == batch)
            .unwrap();
        for r in &mut b.rows {
            if !chosen.contains(&r.entry_id) {
                continue;
            }
            if let Some(f) = s
                .catalog
                .files
                .iter_mut()
                .find(|f| Some(&f.id) == r.file_id.as_ref())
            {
                f.name = r.before.clone();
            }
            r.undo_state = UndoState::Undone;
        }
        s.plan = None;
        s.catalog.result.revision += 1;
        b.record.undone += check.eligible;
        b.record.remaining -= check.eligible;
        b.record.state = if b.record.remaining == 0 {
            BatchState::Undone
        } else {
            BatchState::Partial
        };
        let result = ExecutionResult {
            operation_id: op.into(),
            batch_id: batch.into(),
            outcome: if check.held > 0 {
                Outcome::Partial
            } else {
                Outcome::Succeeded
            },
            applied: check.eligible,
            skipped: check.held,
            unchanged: 0,
            unresolved: 0,
        };
        self.ops
            .insert(op.into(), (key.into(), result.clone(), b.rows.clone()));
        Ok(result)
    }
}
