use crate::model::DiffSegment;
use unicode_segmentation::UnicodeSegmentation;

fn anchors<T: PartialEq>(a: &[T], b: &[T]) -> Vec<(usize, usize)> {
    let stride = b.len() + 1;
    let mut table = vec![0u16; (a.len() + 1) * stride];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            let cell = i * stride + j;
            table[cell] = if a[i] == b[j] {
                table[cell + stride + 1] + 1
            } else {
                table[cell + 1].max(table[cell + stride])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    let mut matches = Vec::new();
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            matches.push((i, j));
            i += 1;
            j += 1;
        } else if table[i * stride + j + 1] >= table[(i + 1) * stride + j] {
            j += 1;
        } else {
            i += 1;
        }
    }
    matches
}
fn units(s: &str) -> (Vec<&str>, Vec<u32>) {
    let g: Vec<_> = s.graphemes(true).collect();
    let mut pos = vec![0];
    for ch in &g {
        pos.push(pos.last().unwrap() + ch.encode_utf16().count() as u32);
    }
    (g, pos)
}
fn tokens<'a>(s: &'a str, gs: &[&'a str]) -> (Vec<&'a str>, Vec<usize>) {
    let mut starts = vec![];
    let mut tokens = vec![];
    let mut previous = None;
    let mut start = 0;
    let mut byte = 0;
    for (i, g) in gs.iter().enumerate() {
        let c = g.chars().next().unwrap();
        let class = if c.is_alphabetic() {
            1
        } else if c.is_numeric() {
            2
        } else {
            0
        };
        if Some(class) != previous || class == 0 {
            if byte > start {
                tokens.push(&s[start..byte]);
            }
            starts.push(i);
            start = byte;
        }
        previous = Some(class);
        byte += g.len();
    }
    if byte > start {
        tokens.push(&s[start..byte]);
    }
    starts.push(gs.len());
    (tokens, starts)
}
pub fn segments(before: &str, after: &str) -> Vec<DiffSegment> {
    if before == after {
        return Vec::new();
    }
    let (a, ap) = units(before);
    let (b, bp) = units(after);
    let (ta, sa) = tokens(before, &a);
    let (tb, sb) = tokens(after, &b);
    let mut ai = 0;
    let mut bi = 0;
    let mut out = Vec::new();
    let mut emit = |i: usize, j: usize, x: usize, y: usize| {
        if i != x || j != y {
            out.push(DiffSegment {
                before_start: ap[i],
                before_end: ap[x],
                after_start: bp[j],
                after_end: bp[y],
            });
        }
    };
    for (x, y) in anchors(&ta, &tb)
        .into_iter()
        .chain(std::iter::once((ta.len(), tb.len())))
    {
        let (end_a, end_b) = (sa[x], sb[y]);
        let (start_a, start_b) = (ai, bi);
        for (u, v) in anchors(&a[start_a..end_a], &b[start_b..end_b]) {
            emit(ai, bi, start_a + u, start_b + v);
            ai = start_a + u + 1;
            bi = start_b + v + 1;
        }
        emit(ai, bi, end_a, end_b);
        if x < ta.len() {
            ai = sa[x + 1];
            bi = sb[y + 1];
        }
    }
    out
}
