use super::rules::{join_name, split_name};
use crate::model::*;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

pub fn name_key(name: &str) -> String {
    // Ordinal comparison does not expand a single character into multiple letters.
    name.nfc()
        .map(|ch| {
            let mut mapped = ch.to_uppercase();
            let first = mapped.next().unwrap();
            if mapped.next().is_some() { ch } else { first }
        })
        .collect()
}
fn forbidden(ch: char) -> bool {
    ch < ' ' || r#"\/:*?"<>|"#.contains(ch)
}
fn reserved_cut(name: &str) -> Option<usize> {
    let token = name.split('.').next()?.trim_end_matches(' ');
    let upper = token.to_ascii_uppercase();
    let device = matches!(
        upper.as_str(),
        "CON" | "AUX" | "NUL" | "PRN" | "CONIN$" | "CONOUT$"
    ) || upper
        .strip_prefix("COM")
        .or_else(|| upper.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    device.then_some(token.len())
}
fn units(s: &str) -> usize {
    s.encode_utf16().count()
}
fn within_budget(stem: &str, ext: &str, suffix: &str) -> Option<String> {
    let budget = 255usize.checked_sub(units(ext) + usize::from(!ext.is_empty()) + units(suffix))?;
    let mut count = 0;
    let mut bytes = 0;
    for g in stem.graphemes(true) {
        let n = units(g);
        if count + n > budget {
            break;
        }
        bytes += g.len();
        count += n;
    }
    let mut base = stem[..bytes].to_string();
    if bytes < stem.len() {
        base.truncate(base.trim_end_matches([' ', '.']).len());
    }
    if base.is_empty() {
        if budget < 8 {
            return None;
        }
        base.push_str("untitled");
    }
    base.push_str(suffix);
    let mut result = join_name(&base, ext);
    if let Some(cut) = reserved_cut(&result) {
        if units(&result) >= 255 {
            // Truncation can expose a reserved token at exactly the length limit.
            let last = result[..cut].grapheme_indices(true).next_back()?.0;
            result.replace_range(last..cut, "_");
        } else {
            result.insert(cut, '_');
        }
    }
    Some(result)
}
pub(super) fn numbered(name: &str, n: u32) -> Option<String> {
    let (stem, extension) = split_name(name);
    within_budget(stem, extension, &format!(" ({n})"))
}
fn note(row: &mut PreviewRow, reason: AutoResolveReason, before: &str, after: &str) {
    row.auto_resolved.push(AutoResolveDetail {
        reason,
        before: before.to_owned(),
        after: after.to_owned(),
    });
}
pub(super) fn validate(row: &mut PreviewRow, stem: &str, ext: &str, policy: ConflictPolicy) {
    let auto = policy == ConflictPolicy::AutoResolve;
    let mut target = join_name(stem, ext);
    let mut pos = 0;
    for ch in target.chars() {
        let end = pos + ch.len_utf16() as u32;
        if forbidden(ch) {
            row.invalid_ranges.push(InvalidRange { start: pos, end });
        }
        pos = end;
    }
    if !row.invalid_ranges.is_empty() {
        if auto {
            let clean: String = target
                .chars()
                .map(|ch| if forbidden(ch) { '_' } else { ch })
                .collect();
            note(row, AutoResolveReason::InvalidCharacter, &target, &clean);
            target = clean;
            row.invalid_ranges.clear();
        } else {
            row.conflicts.push(ConflictKind::InvalidCharacter);
        }
    }
    let stripped = target.trim_end_matches(['.', ' ']);
    if stripped.len() != target.len() {
        if auto {
            let clean = stripped.to_owned();
            note(row, AutoResolveReason::TrailingDotOrSpace, &target, &clean);
            target = clean;
        } else {
            row.conflicts.push(ConflictKind::TrailingDotOrSpace);
        }
    }
    if stem.is_empty() || target.is_empty() {
        if auto {
            let new = if stem.is_empty() && !ext.is_empty() {
                format!("untitled{target}")
            } else {
                "untitled".into()
            };
            note(row, AutoResolveReason::EmptyName, &target, &new);
            target = new;
        } else {
            row.conflicts.push(ConflictKind::EmptyName);
        }
    }
    if let Some(cut) = reserved_cut(&target) {
        if auto {
            let mut new = target.clone();
            new.insert(cut, '_');
            note(row, AutoResolveReason::ReservedName, &target, &new);
            target = new;
        } else {
            row.conflicts.push(ConflictKind::ReservedName);
        }
    }
    if units(&target) > 255 {
        let (s, e) = split_name(&target);
        if let Some(new) = auto.then(|| within_budget(s, e, "")).flatten() {
            note(row, AutoResolveReason::ComponentTooLong, &target, &new);
            target = new;
        } else {
            row.conflicts.push(ConflictKind::ComponentTooLong);
        }
    }
    row.after = Some(target);
}
pub(super) fn check_path(row: &mut PreviewRow, parent: &str) {
    if let Some(name) = &row.after {
        let len = units(parent) + usize::from(!parent.ends_with(['\\', '/'])) + units(name) + 1;
        if len > 32_767 {
            row.conflicts.push(ConflictKind::PathTooLong);
        } else if len > 260 {
            row.warnings.push(WarningKind::LegacyPathLength);
        }
    }
}
