use super::{diff, rules, validator};
use crate::model::*;
use chrono::NaiveDate;
use std::collections::{HashMap, HashSet, VecDeque};

pub type EvaluatedRow = (PreviewRow, Vec<TraceStep>);
type Key = (String, String);
fn key(parent: &str, name: &str) -> Key {
    (validator::name_key(parent), validator::name_key(name))
}
fn conflict(row: &mut PreviewRow, kind: ConflictKind) {
    if !row.conflicts.contains(&kind) {
        row.conflicts.push(kind);
    }
}

fn reserve_strict(rows: &mut [PreviewRow], files: &[FileItem], occupied: &HashSet<Key>) {
    let mut targets: HashMap<Key, Vec<usize>> = HashMap::new();
    let mut held = VecDeque::new();
    let mut visited = HashSet::new();
    for (i, row) in rows.iter_mut().enumerate() {
        if let Some(target) = &row.after {
            let k = key(&files[i].display_parent, target);
            targets.entry(k.clone()).or_default().push(i);
            if occupied.contains(&k) && row.before != *target {
                conflict(row, ConflictKind::TargetOccupied);
            }
        }
        if row.after.as_ref() == Some(&row.before) || !row.conflicts.is_empty() {
            held.push_back(i);
        }
    }
    for group in targets.values().filter(|g| g.len() > 1) {
        for &i in group {
            conflict(&mut rows[i], ConflictKind::DuplicateTarget);
            held.push_back(i);
        }
    }
    while let Some(i) = held.pop_front() {
        if !visited.insert(i) {
            continue;
        }
        let blocked = key(&files[i].display_parent, &rows[i].before);
        if let Some(dependents) = targets.get(&blocked) {
            for &j in dependents {
                if j != i && rows[j].after.as_ref() != Some(&rows[j].before) {
                    conflict(&mut rows[j], ConflictKind::TargetOccupied);
                    held.push_back(j);
                }
            }
        }
    }
}

fn reserve_auto(rows: &mut [PreviewRow], files: &[FileItem], occupied: &HashSet<Key>) {
    let mut fixed = occupied.clone();
    for (r, f) in rows.iter().zip(files) {
        if !r.conflicts.is_empty() || r.after.as_ref() == Some(&r.before) {
            fixed.insert(key(&f.display_parent, &r.before));
        }
    }
    // A name that cannot be shortened to fit its suffix stays in place.
    // Reserve that source, then reassign the affected proposals before publishing a plan.
    loop {
        let mut assigned = HashSet::new();
        let mut next = HashMap::new();
        let mut fixes = Vec::new();
        let mut retry = false;
        for (i, (row, f)) in rows.iter_mut().zip(files).enumerate() {
            if !row.conflicts.is_empty() {
                continue;
            }
            let Some(name) = row.after.as_deref() else {
                continue;
            };
            if row.before == name {
                continue;
            }
            let k = key(&f.display_parent, name);
            if !fixed.contains(&k) && assigned.insert(k.clone()) {
                continue;
            }
            let reason = if fixed.contains(&k) {
                AutoResolveReason::TargetOccupied
            } else {
                AutoResolveReason::DuplicateTarget
            };
            let number = next.entry(k).or_insert(2);
            loop {
                let Some(candidate) = validator::numbered(name, *number) else {
                    conflict(row, ConflictKind::ComponentTooLong);
                    fixed.insert(key(&f.display_parent, &f.name));
                    retry = true;
                    break;
                };
                *number += 1;
                let candidate_key = key(&f.display_parent, &candidate);
                if fixed.contains(&candidate_key) || !assigned.insert(candidate_key) {
                    continue;
                }
                if f.display_parent.encode_utf16().count() + candidate.encode_utf16().count() + 2
                    > 32767
                {
                    conflict(row, ConflictKind::PathTooLong);
                    fixed.insert(key(&f.display_parent, &f.name));
                    retry = true;
                    break;
                }
                fixes.push((i, reason, candidate));
                break;
            }
        }
        if retry {
            continue;
        }
        for (i, reason, after) in fixes {
            let row = &mut rows[i];
            let before = row.after.replace(after.clone()).unwrap();
            row.auto_resolved.push(AutoResolveDetail {
                reason,
                before,
                after,
            });
        }
        break;
    }
}

pub fn evaluate_compact(
    files: &[FileItem],
    rules: &[RenameRule],
    policy: ConflictPolicy,
    occupied: &[(String, String)],
    today: NaiveDate,
) -> Result<Vec<PreviewRow>, AppError> {
    evaluate_compact_checked(files, rules, policy, occupied, today, &HashMap::new())
}

pub fn evaluate_compact_checked(
    files: &[FileItem],
    rules: &[RenameRule],
    policy: ConflictPolicy,
    occupied: &[(String, String)],
    today: NaiveDate,
    hard: &HashMap<Id, ConflictKind>,
) -> Result<Vec<PreviewRow>, AppError> {
    if files.len() > 10_000 {
        return Err(AppError::simple(ErrorCode::InvalidInput));
    }
    let compiled = rules::compile(rules)?;
    let mut rows = Vec::with_capacity(files.len());
    for (i, file) in files.iter().enumerate() {
        let a = rules::apply(file, i as u32, &compiled, today, false);
        let mut row = PreviewRow {
            file_id: file.id.clone(),
            before: file.name.clone(),
            after: None,
            status: PreviewStatus::Unchanged,
            auto_resolved: vec![],
            diff: vec![],
            conflicts: vec![],
            invalid_ranges: vec![],
            warnings: a.warnings,
        };
        if let Some(c) = a.conflict {
            row.conflicts.push(c);
        } else {
            validator::validate(&mut row, &a.stem, &a.extension, policy);
            validator::check_path(&mut row, &file.display_parent);
        }
        if let Some(&reason) = hard.get(&file.id) {
            conflict(&mut row, reason);
        }
        rows.push(row);
    }
    let occupied = occupied
        .iter()
        .map(|(parent, name)| key(parent, name))
        .collect();
    if policy == ConflictPolicy::AutoResolve {
        reserve_auto(&mut rows, files, &occupied);
    } else {
        reserve_strict(&mut rows, files, &occupied);
    }
    for (row, file) in rows.iter_mut().zip(files) {
        let changed = row.after.as_ref().is_some_and(|name| name != &row.before);
        row.status = if !row.conflicts.is_empty() {
            if policy == ConflictPolicy::Block {
                PreviewStatus::Blocked
            } else {
                PreviewStatus::Skipped
            }
        } else if changed {
            PreviewStatus::Changed
        } else {
            PreviewStatus::Unchanged
        };
        if changed && let Some(after) = &row.after {
            let old_ext = rules::split_name(&row.before).1;
            let new_ext = rules::split_name(after).1;
            if old_ext != new_ext && validator::name_key(old_ext) != validator::name_key(new_ext) {
                row.warnings.push(WarningKind::ExtensionChange);
            }
            if !row.auto_resolved.is_empty()
                && !row.warnings.contains(&WarningKind::LegacyPathLength)
                && file.display_parent.encode_utf16().count() + after.encode_utf16().count() + 2
                    > 260
            {
                row.warnings.push(WarningKind::LegacyPathLength);
            }
        }
    }
    Ok(rows)
}

fn attach_diff(row: &mut PreviewRow) {
    if row.diff.is_empty()
        && let Some(after) = &row.after
    {
        row.diff = diff::segments(&row.before, after);
    }
}
fn trace_compiled(
    file: &FileItem,
    ordinal: u32,
    row: &PreviewRow,
    compiled: &[rules::Compiled<'_>],
    today: NaiveDate,
) -> Vec<TraceStep> {
    let mut steps = rules::apply(file, ordinal, compiled, today, true).steps;
    steps.extend(row.auto_resolved.iter().map(|d| TraceStep {
        rule_id: None,
        kind: TraceKind::AutoResolve,
        enabled: true,
        before: d.before.clone(),
        after: d.after.clone(),
    }));
    steps
}
pub fn trace_for(
    file: &FileItem,
    ordinal: u32,
    row: &PreviewRow,
    rules: &[RenameRule],
    today: NaiveDate,
) -> Result<Vec<TraceStep>, AppError> {
    Ok(trace_compiled(
        file,
        ordinal,
        row,
        &rules::compile(rules)?,
        today,
    ))
}
pub fn evaluate(
    files: &[FileItem],
    rules: &[RenameRule],
    policy: ConflictPolicy,
    occupied: &[(String, String)],
    today: NaiveDate,
) -> Result<Vec<EvaluatedRow>, AppError> {
    let rows = evaluate_compact(files, rules, policy, occupied, today)?;
    let compiled = rules::compile(rules)?;
    Ok(files
        .iter()
        .zip(rows)
        .enumerate()
        .map(|(i, (file, mut row))| {
            attach_diff(&mut row);
            let trace = trace_compiled(file, i as u32, &row, &compiled, today);
            (row, trace)
        })
        .collect())
}
fn page_iter<'a>(
    rows: impl Iterator<Item = &'a PreviewRow>,
    status: Option<PreviewStatus>,
    warning: Option<WarningKind>,
    query: Option<&str>,
    auto_resolved_only: bool,
    offset: u32,
    limit: u32,
) -> PreviewRowsPage {
    let query = query.filter(|s| !s.is_empty()).map(validator::name_key);
    let mut page = PreviewRowsPage {
        count: 0,
        rows: Vec::new(),
    };
    for row in rows {
        if status.is_some_and(|s| s != row.status)
            || warning.is_some_and(|w| !row.warnings.contains(&w))
            || auto_resolved_only && row.auto_resolved.is_empty()
        {
            continue;
        }
        if let Some(q) = &query
            && !validator::name_key(&row.before).contains(q)
            && !row
                .after
                .as_deref()
                .is_some_and(|s| validator::name_key(s).contains(q))
        {
            continue;
        }
        if page.count >= offset && page.rows.len() < (limit as usize) {
            let mut row = row.clone();
            attach_diff(&mut row);
            page.rows.push(row);
        }
        page.count += 1;
    }
    page
}
pub fn page(
    rows: &[EvaluatedRow],
    status: Option<PreviewStatus>,
    warning: Option<WarningKind>,
    query: Option<&str>,
    auto_resolved_only: bool,
    offset: u32,
    limit: u32,
) -> PreviewRowsPage {
    page_iter(
        rows.iter().map(|(row, _)| row),
        status,
        warning,
        query,
        auto_resolved_only,
        offset,
        limit,
    )
}
pub fn compact_page(
    rows: &[PreviewRow],
    status: Option<PreviewStatus>,
    warning: Option<WarningKind>,
    query: Option<&str>,
    auto_resolved_only: bool,
    offset: u32,
    limit: u32,
) -> PreviewRowsPage {
    page_iter(
        rows.iter(),
        status,
        warning,
        query,
        auto_resolved_only,
        offset,
        limit,
    )
}
type Counts = (PlanTotals, std::collections::BTreeMap<WarningKind, u32>);
pub fn compact_totals(rows: &[PreviewRow]) -> Counts {
    count_rows(rows.iter())
}
pub fn totals(rows: &[EvaluatedRow]) -> Counts {
    count_rows(rows.iter().map(|(row, _)| row))
}
fn count_rows<'a>(rows: impl Iterator<Item = &'a PreviewRow>) -> Counts {
    let mut counts = PlanTotals::default();
    let mut warnings = std::collections::BTreeMap::new();
    for row in rows {
        match row.status {
            PreviewStatus::Blocked => counts.blocked += 1,
            PreviewStatus::Changed => counts.changed += 1,
            PreviewStatus::Pending => counts.pending += 1,
            PreviewStatus::Skipped => counts.skipped += 1,
            PreviewStatus::Unchanged => counts.unchanged += 1,
        }
        counts.auto_resolved += u32::from(!row.auto_resolved.is_empty());
        for &w in &row.warnings {
            *warnings.entry(w).or_default() += 1;
        }
    }
    (counts, warnings)
}
