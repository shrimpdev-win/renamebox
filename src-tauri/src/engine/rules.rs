use crate::model::*;
use chrono::{DateTime, Local, NaiveDate};
use regex::{Regex, RegexBuilder};
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

pub fn split_name(name: &str) -> (&str, &str) {
    match name.rsplit_once('.') {
        Some((stem, ext))
            if !stem.is_empty() && !ext.is_empty() && !ext.chars().any(char::is_whitespace) =>
        {
            (stem, ext)
        }
        _ => (name, ""),
    }
}
pub fn join_name(stem: &str, ext: &str) -> String {
    if ext.is_empty() {
        stem.to_owned()
    } else {
        format!("{stem}.{ext}")
    }
}

enum Replacement {
    Text(String),
    Capture(usize),
}

fn replacement_tokens(re: &Regex, input: &str, id: &str) -> Result<Vec<Replacement>, AppError> {
    let invalid = |group: &str| {
        AppError::simple(ErrorCode::InvalidCapture)
            .with_param("group", group)
            .with_rule(id)
    };
    let mut parts = Vec::new();
    let mut literal = String::new();
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '$' {
            literal.push(ch);
            continue;
        }
        let reference = match chars.peek() {
            Some('$') => {
                chars.next();
                literal.push('$');
                continue;
            }
            Some('{') => {
                chars.next();
                let mut name = String::new();
                loop {
                    match chars.next() {
                        Some('}') => break,
                        Some(c) => name.push(c),
                        None => return Err(invalid(if name.is_empty() { "${" } else { &name })),
                    }
                }
                name
            }
            Some(c) if c.is_ascii_digit() => {
                let mut name = String::new();
                while let Some(c) = chars.next_if(char::is_ascii_digit) {
                    name.push(c)
                }
                name
            }
            _ => {
                literal.push('$');
                continue;
            }
        };
        let index = reference
            .parse::<usize>()
            .ok()
            .filter(|i| *i < re.captures_len())
            .or_else(|| {
                re.capture_names()
                    .position(|name| name == Some(reference.as_str()))
            })
            .ok_or_else(|| {
                invalid(if reference.is_empty() {
                    "${}"
                } else {
                    &reference
                })
            })?;
        if !literal.is_empty() {
            parts.push(Replacement::Text(std::mem::take(&mut literal)));
        }
        parts.push(Replacement::Capture(index));
    }
    if !literal.is_empty() {
        parts.push(Replacement::Text(literal));
    }
    Ok(parts)
}

// Boundaries map normalized matches and captures back to the spelling on disk.
struct NfcText<'a> {
    original: &'a str,
    normalized: String,
    bounds: Vec<(usize, usize)>,
}
impl<'a> NfcText<'a> {
    fn new(original: &'a str) -> Self {
        let mut normalized = String::with_capacity(original.len());
        let mut bounds = Vec::new();
        for (at, g) in original.grapheme_indices(true) {
            bounds.push((normalized.len(), at));
            normalized.extend(g.nfc());
        }
        bounds.push((normalized.len(), original.len()));
        Self {
            original,
            normalized,
            bounds,
        }
    }
    fn copy(&self, dest: &mut String, start: usize, end: usize) {
        if start == end {
            return;
        }
        let lo = self.bounds.partition_point(|(p, _)| *p < start);
        let hi = self.bounds.partition_point(|(p, _)| *p <= end) - 1;
        if lo > hi {
            dest.push_str(&self.normalized[start..end]);
            return;
        }
        let (first, a) = self.bounds[lo];
        let (last, b) = self.bounds[hi];
        dest.push_str(&self.normalized[start..first]);
        dest.push_str(&self.original[a..b]);
        dest.push_str(&self.normalized[last..end]);
    }
}
struct Replacer {
    regex: Regex,
    tokens: Vec<Replacement>,
    first: bool,
}
impl Replacer {
    fn apply(&self, src: &str) -> Result<String, ConflictKind> {
        let view = NfcText::new(src);
        let mut out = String::new();
        let mut at = 0;
        for cap in self.regex.captures_iter(&view.normalized) {
            let whole = cap.get(0).expect("capture zero exists");
            view.copy(&mut out, at, whole.start());
            for token in &self.tokens {
                match token {
                    Replacement::Text(s) => out.push_str(s),
                    Replacement::Capture(i) => {
                        if let Some(m) = cap.get(*i) {
                            view.copy(&mut out, m.start(), m.end());
                        }
                    }
                }
                if out.len() > 16_384 {
                    return Err(ConflictKind::RuleLimit);
                }
            }
            at = whole.end();
            if self.first {
                break;
            }
        }
        view.copy(&mut out, at, view.normalized.len());
        Ok(out)
    }
}

pub struct Compiled<'a> {
    rule: &'a RenameRule,
    replacer: Option<Replacer>,
    date_format: Option<String>,
}
fn date_pattern(format: &str) -> Option<String> {
    let mut rest = format;
    let mut result = String::new();
    if rest.is_empty() {
        return None;
    }
    while !rest.is_empty() {
        if let Some((token, fmt)) = [("YYYY", "%Y"), ("YY", "%y"), ("MM", "%m"), ("DD", "%d")]
            .into_iter()
            .find(|(t, _)| rest.starts_with(t))
        {
            result.push_str(fmt);
            rest = &rest[token.len()..];
        } else {
            let c = rest.chars().next()?;
            if !" ._-".contains(c) {
                return None;
            }
            result.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    Some(result)
}
pub fn compile(rules: &[RenameRule]) -> Result<Vec<Compiled<'_>>, AppError> {
    if rules.len() > 64 {
        return Err(AppError::simple(ErrorCode::InvalidRule));
    }
    let mut ids = HashSet::new();
    let mut compiled = Vec::new();
    for rule in rules {
        let invalid = || AppError::simple(ErrorCode::InvalidRule).with_rule(rule.id());
        if !ids.insert(rule.id()) || rule.id().is_empty() {
            return Err(invalid());
        }
        let mut entry = Compiled {
            rule,
            replacer: None,
            date_format: None,
        };
        if rule.enabled() {
            match rule {
                RenameRule::Replace {
                    find,
                    replacement,
                    regex,
                    case_sensitive,
                    match_mode,
                    ..
                } => {
                    if find.is_empty() {
                        return Err(invalid().with_param("reason", "emptyFind"));
                    }
                    if (*regex && find.len() > 1024)
                        || find.len() > 16384
                        || replacement.len() > 16384
                    {
                        return Err(invalid());
                    }
                    let nfc: String = find.nfc().collect();
                    let pattern = if *regex { nfc } else { regex::escape(&nfc) };
                    let re = RegexBuilder::new(&pattern)
                        .size_limit(1 << 20)
                        .case_insensitive(!*case_sensitive)
                        .build()
                        .map_err(|_| invalid())?;
                    let tokens = if *regex {
                        replacement_tokens(&re, replacement, rule.id())?
                    } else {
                        vec![Replacement::Text(replacement.clone())]
                    };
                    entry.replacer = Some(Replacer {
                        regex: re,
                        tokens,
                        first: *match_mode == ReplaceMatch::First,
                    });
                }
                RenameRule::Date { format, .. } | RenameRule::FixedDate { format, .. } => {
                    if format.len() > 1024 {
                        return Err(invalid());
                    }
                    entry.date_format = Some(date_pattern(format).ok_or_else(invalid)?);
                    if let RenameRule::FixedDate { date, .. } = rule
                        && iso_date(date).is_none()
                    {
                        return Err(invalid());
                    }
                }
                RenameRule::Sequence { step, width, .. }
                    if *step == 0 || !(1..=9).contains(width) =>
                {
                    return Err(invalid());
                }
                _ => {}
            }
        }
        compiled.push(entry);
    }
    Ok(compiled)
}
fn iso_date(date: &str) -> Option<NaiveDate> {
    if date.len() != 10 {
        return None;
    }
    NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()
}
fn local_date(ms: Option<i64>) -> Option<NaiveDate> {
    Some(
        DateTime::from_timestamp_millis(ms?)?
            .with_timezone(&Local)
            .date_naive(),
    )
}
fn attach(base: &str, value: &str, sep: &str, side: Side) -> String {
    match side {
        Side::Prefix => format!("{value}{sep}{base}"),
        Side::Suffix => format!("{base}{sep}{value}"),
    }
}
fn index_of(s: &str, index: u32) -> usize {
    s.grapheme_indices(true)
        .nth(index as usize)
        .map_or(s.len(), |(i, _)| i)
}
fn strip_parentheses(src: &str) -> String {
    let mut out = String::new();
    let mut starts = Vec::new();
    for c in src.chars() {
        match c {
            '(' => {
                starts.push(out.len());
                out.push(c)
            }
            ')' if !starts.is_empty() => out.truncate(starts.pop().unwrap()),
            _ => out.push(c),
        }
    }
    out
}
fn title(src: &str) -> String {
    let mut out = String::new();
    let mut first = true;
    for ch in src.chars() {
        if ch.is_whitespace() || ch == '-' || ch == '_' {
            first = true;
            out.push(ch);
        } else if ch.is_uppercase() || ch.is_lowercase() {
            if first {
                out.extend(ch.to_uppercase());
                first = false;
            } else {
                out.extend(ch.to_lowercase());
            }
        } else {
            out.push(ch);
        }
    }
    out
}
pub struct Applied {
    pub stem: String,
    pub extension: String,
    pub steps: Vec<TraceStep>,
    pub warnings: Vec<WarningKind>,
    pub conflict: Option<ConflictKind>,
}
pub fn apply(
    file: &FileItem,
    ordinal: u32,
    compiled: &[Compiled<'_>],
    today: NaiveDate,
    with_trace: bool,
) -> Applied {
    let (stem, ext) = split_name(&file.name);
    let mut a = Applied {
        stem: stem.to_owned(),
        extension: ext.to_owned(),
        steps: Vec::new(),
        warnings: Vec::new(),
        conflict: None,
    };
    for c in compiled {
        let before = with_trace.then(|| join_name(&a.stem, &a.extension));
        if c.rule.enabled() {
            if let Err(err) = c.step(&mut a, file, ordinal, today) {
                a.conflict = Some(err);
                break;
            }
            if a.stem.encode_utf16().count()
                + a.extension.encode_utf16().count()
                + usize::from(!a.extension.is_empty())
                > 4096
            {
                a.conflict = Some(ConflictKind::RuleLimit);
                break;
            }
        }
        if let Some(before) = before {
            a.steps.push(TraceStep {
                rule_id: Some(c.rule.id().to_owned()),
                kind: TraceKind::Rule,
                enabled: c.rule.enabled(),
                before,
                after: join_name(&a.stem, &a.extension),
            });
        }
    }
    a
}
impl Compiled<'_> {
    fn step(
        &self,
        a: &mut Applied,
        file: &FileItem,
        ordinal: u32,
        today: NaiveDate,
    ) -> Result<(), ConflictKind> {
        let stem = &mut a.stem;
        match self.rule {
            RenameRule::Date {
                side, separator, ..
            }
            | RenameRule::FixedDate {
                side, separator, ..
            } => {
                let date = match self.rule {
                    RenameRule::FixedDate { date, .. } => iso_date(date),
                    RenameRule::Date { source, .. } => match source {
                        DateSource::Today => Some(today),
                        DateSource::Modified => local_date(file.modified_at_ms),
                        DateSource::Created => local_date(file.created_at_ms),
                        DateSource::Exif => {
                            file.exif_date.as_deref().and_then(iso_date).or_else(|| {
                                if !a.warnings.contains(&WarningKind::ExifFallback) {
                                    a.warnings.push(WarningKind::ExifFallback);
                                }
                                local_date(file.modified_at_ms)
                            })
                        }
                    },
                    _ => unreachable!(),
                }
                .ok_or(ConflictKind::UnavailableMetadata)?;
                *stem = attach(
                    stem,
                    &date
                        .format(self.date_format.as_deref().unwrap())
                        .to_string(),
                    separator,
                    *side,
                );
            }
            RenameRule::Sequence {
                start,
                step,
                width,
                position,
                separator,
                ..
            } => {
                let n = ordinal
                    .checked_mul(*step)
                    .and_then(|v| v.checked_add(*start))
                    .ok_or(ConflictKind::RuleLimit)?;
                let txt = format!("{n:0width$}", width = *width as usize);
                *stem = match position {
                    SequencePosition::Replace => txt,
                    SequencePosition::Prefix => attach(stem, &txt, separator, Side::Prefix),
                    SequencePosition::Suffix => attach(stem, &txt, separator, Side::Suffix),
                };
            }
            RenameRule::Replace { .. } => *stem = self.replacer.as_ref().unwrap().apply(stem)?,
            RenameRule::TrimEnd { count, .. } => {
                let cut = stem
                    .grapheme_indices(true)
                    .rev()
                    .nth(count.saturating_sub(1) as usize)
                    .map_or(0, |(i, _)| i);
                if *count > 0 {
                    stem.truncate(cut);
                }
            }
            RenameRule::ReplaceAllName { text, .. } => stem.clone_from(text),
            RenameRule::NormalizeNfc { .. } => *stem = stem.nfc().collect(),
            RenameRule::Insert {
                index,
                text,
                position,
                ..
            } => {
                let i = match position {
                    InsertPosition::Front => 0,
                    InsertPosition::Back => stem.len(),
                    InsertPosition::Index => index_of(stem, *index),
                };
                stem.insert_str(i, text);
            }
            RenameRule::Remove { index, count, .. } => {
                let start = index_of(stem, *index);
                let end = start + index_of(&stem[start..], *count);
                stem.replace_range(start..end, "");
            }
            RenameRule::RemoveParentheses { .. } => *stem = strip_parentheses(stem),
            RenameRule::Whitespace {
                replacement,
                trim_edges,
                ..
            } => {
                let mut out = String::new();
                let mut in_ws = false;
                for ch in if *trim_edges {
                    stem.trim()
                } else {
                    stem.as_str()
                }
                .chars()
                {
                    if ch.is_whitespace() {
                        if !in_ws {
                            out.push_str(replacement);
                        }
                        in_ws = true;
                    } else {
                        in_ws = false;
                        out.push(ch);
                    }
                    if out.len() > 16384 {
                        return Err(ConflictKind::RuleLimit);
                    }
                }
                *stem = out;
            }
            RenameRule::MapChars {
                characters,
                replacement,
                ..
            } => {
                let mut out = String::new();
                for ch in stem.chars() {
                    if characters.contains(ch) {
                        out.push_str(replacement);
                    } else {
                        out.push(ch);
                    }
                    if out.len() > 16384 {
                        return Err(ConflictKind::RuleLimit);
                    }
                }
                *stem = out;
            }
            RenameRule::LetterCase { style, .. } => {
                *stem = match style {
                    LetterCaseStyle::Lower => stem.to_lowercase(),
                    LetterCaseStyle::Upper => stem.to_uppercase(),
                    LetterCaseStyle::Title => title(stem),
                }
            }
            RenameRule::Extension { action, .. } => {
                a.extension = match action {
                    ExtensionAction::Lower => a.extension.to_lowercase(),
                    ExtensionAction::Upper => a.extension.to_uppercase(),
                }
            }
            RenameRule::ExtensionSet { value, .. } => {
                a.extension = value.trim_start_matches('.').to_owned()
            }
        }
        Ok(())
    }
}
