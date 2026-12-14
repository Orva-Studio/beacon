//! Text away from macOS: laid out by cosmic-text and drawn by tiny-skia from the glyphs' outlines, as Core Text does on
//! a Mac (src/text.rs): the same spec, line breaking in the box, alignment, line spacing, outline and caret layout.
//! Fonts are found by family name; one that isn't installed is asked of fontconfig, so the stand-ins the cloud image
//! gives the Mac's fonts (worker/fonts.conf: Avenir Next → Nunito Sans…) apply, as they do to its motion graphics.
//! Built on a Mac too, for its tests (lib.rs).

use cosmic_text::{Attrs, Buffer, CacheKeyFlags, Command, Family, FontSystem, LayoutGlyph, Metrics, Shaping, Style, SwashCache, Weight, Wrap};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tiny_skia::{Color, FillRule, LineCap, LineJoin, Paint, PathBuilder, Pixmap, PixmapPaint, Stroke, Transform};

use crate::sources::Pixels;
use crate::{Error, Result};

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextSpec {
    pub text: String,
    /// Font family, e.g. "Suisse Intl".
    pub font: String,
    /// CSS weight, 100–900.
    #[serde(default = "regular")]
    pub weight: f64,
    #[serde(default)]
    pub italic: bool,
    /// Points, in box units.
    pub size: f64,
    /// Straight RGBA, 0–1.
    pub color: [f64; 4],
    /// Extra space between characters, in points.
    #[serde(default)]
    pub tracking: f64,
    /// Extra space between lines, in points.
    #[serde(default)]
    pub line_spacing: f64,
    /// "left" | "center" | "right"
    #[serde(default = "center")]
    pub align: String,
    /// "top" | "center" | "bottom"
    #[serde(default = "center")]
    pub valign: String,
    /// The text box, in box units.
    pub width: f64,
    pub height: f64,
    /// Raster pixels per box unit.
    #[serde(default = "unit")]
    pub scale: f64,
    /// A line drawn round the outside of every glyph; the raster grows by `pad()` on every side to hold it.
    #[serde(default)]
    pub outline: Option<Outline>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Outline {
    /// Straight RGBA, 0–1.
    pub color: [f64; 4],
    /// Box units out from the glyphs' edges.
    pub width: f64,
}

impl TextSpec {
    /// Box units the raster reaches past the text box on each side (`textPad` in `scene.ts`).
    pub fn pad(&self) -> f64 {
        match &self.outline {
            Some(o) if o.width > 0.0 && o.color[3] > 0.0 => o.width.ceil(),
            _ => 0.0,
        }
    }
}

fn regular() -> f64 {
    400.0
}
fn center() -> String {
    "center".into()
}
fn unit() -> f64 {
    1.0
}

/// What a family that isn't installed, and that fontconfig has no stand-in for, is drawn in: the first there.
const FALLBACKS: [&str; 4] = ["Helvetica Neue", "TeX Gyre Heros", "Inter", "DejaVu Sans"];

struct Fonts {
    system: FontSystem,
    glyphs: SwashCache,
    /// A family asked for → the installed one it's drawn in.
    families: HashMap<String, String>,
}

/// The fonts Beacon ships: the app's engine folder's `fonts` (beside its tools), else the repo's.
fn fonts_dir() -> PathBuf {
    let bundled = beacon_decode::tool("fonts");
    if bundled.is_dir() { bundled } else { PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../fonts")) }
}

/// The system's fonts and Beacon's own, read once (it takes a moment) and shared.
fn fonts() -> &'static Mutex<Fonts> {
    static FONTS: OnceLock<Mutex<Fonts>> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut system = FontSystem::new();
        system.db_mut().load_fonts_dir(fonts_dir());
        for path in crate::downloaded_fonts() {
            let _ = system.db_mut().load_font_file(path);
        }
        Mutex::new(Fonts { system, glyphs: SwashCache::new(), families: HashMap::new() })
    })
}

/// A font file fetched while Beacon runs, usable from now on; text drawn before is drawn again.
pub fn register_font(path: &std::path::Path) -> bool {
    let mut fonts = fonts().lock().unwrap_or_else(|e| e.into_inner());
    let ok = fonts.system.db_mut().load_font_file(path).is_ok();
    // A family that fell back to a stand-in may be here now.
    fonts.families.clear();
    drop(fonts);
    crate::FONTS_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    ok
}

fn installed(system: &FontSystem, family: &str) -> bool {
    system.db().faces().any(|f| f.families.iter().any(|(name, _)| name.eq_ignore_ascii_case(family)))
}

/// fontconfig's pick for a family (its aliases and substitutions); none where there's no fc-match (a Mac).
fn fc_match(family: &str) -> Option<String> {
    let out = std::process::Command::new("fc-match").args(["-f", "%{family[0]}", family]).output().ok()?;
    let name = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (out.status.success() && !name.is_empty()).then_some(name)
}

/// The installed family `asked` is drawn in: itself, fontconfig's stand-in, else the first fallback there.
fn family(fonts: &mut Fonts, asked: &str) -> String {
    if let Some(found) = fonts.families.get(asked) {
        return found.clone();
    }
    let found = if installed(&fonts.system, asked) {
        asked.to_string()
    } else if let Some(alias) = fc_match(asked).filter(|a| installed(&fonts.system, a)) {
        alias
    } else {
        FALLBACKS.iter().find(|f| installed(&fonts.system, f)).map_or_else(|| asked.to_string(), |f| (*f).to_string())
    };
    fonts.families.insert(asked.to_string(), found.clone());
    found
}

/// A family's ascent, descent and leading at `size` pixels, from its face nearest the weight and slant: Core Text's
/// natural line height is their sum.
fn line_metrics(fonts: &mut Fonts, family: &str, weight: u16, italic: bool, size: f32) -> (f32, f32, f32) {
    let face = fonts
        .system
        .db()
        .faces()
        .filter(|f| f.families.iter().any(|(name, _)| name.eq_ignore_ascii_case(family)))
        .min_by_key(|f| (i32::from(f.weight.0) - i32::from(weight)).abs() + if (f.style != Style::Normal) != italic { 1000 } else { 0 })
        .map(|f| f.id);
    let Some(font) = face.and_then(|id| fonts.system.get_font(id, Weight(weight))) else {
        return (size * 0.8, size * 0.2, 0.0);
    };
    let m = font.metrics();
    let em = f32::from(m.units_per_em.max(1));
    (m.ascent / em * size, -m.descent / em * size, m.leading.max(0.0) / em * size)
}

/// One laid-out line: its glyphs, where it starts (x) and its baseline (y down), in raster pixels from the box's
/// top left, and the bytes of the text it holds.
struct Line {
    glyphs: Vec<LayoutGlyph>,
    x: f32,
    baseline: f32,
    /// Byte offsets into the whole text, `end` exclusive.
    start: usize,
    end: usize,
    /// Which paragraph (cosmic-text's line) it's from.
    paragraph: usize,
}

struct Laid {
    lines: Vec<Line>,
    ascent: f32,
    descent: f32,
    w: usize,
    h: usize,
}

/// Byte offset of each paragraph (cosmic-text's lines, split at line breaks) in the text.
fn paragraph_starts(text: &str) -> Vec<usize> {
    let mut starts = vec![0];
    starts.extend(text.match_indices('\n').map(|(i, _)| i + 1));
    starts
}

fn lay_out(fonts: &mut Fonts, spec: &TextSpec) -> Laid {
    let s = spec.scale.max(0.01);
    let (w, h) = ((spec.width * s).round().max(1.0) as usize, (spec.height * s).round().max(1.0) as usize);
    let size = (spec.size * s).max(0.1) as f32;
    let weight = spec.weight.clamp(1.0, 1000.0).round() as u16;
    let family = family(fonts, &spec.font);
    let (ascent, descent, leading) = line_metrics(fonts, &family, weight, spec.italic, size);
    let line_height = (ascent + descent + leading).max(1.0);
    let attrs = Attrs::new()
        .family(Family::Name(&family))
        .weight(Weight(weight))
        .style(if spec.italic { Style::Italic } else { Style::Normal })
        .cache_key_flags(CacheKeyFlags::DISABLE_HINTING)
        .letter_spacing((spec.tracking * s) as f32 / size);
    let mut buffer = Buffer::new(&mut fonts.system, Metrics::new(size, line_height));
    buffer.set_wrap(Wrap::WordOrGlyph);
    buffer.set_size(Some(w as f32), None);
    buffer.set_text(&spec.text, &attrs, Shaping::Advanced, None);
    buffer.shape_until_scroll(&mut fonts.system, false);

    let paragraphs = paragraph_starts(&spec.text);
    let mut lines: Vec<Line> = buffer
        .layout_runs()
        .map(|run| {
            let at = paragraphs.get(run.line_i).copied().unwrap_or(0);
            // Its width without trailing spaces, as Core Text aligns it.
            let width = run.glyphs.iter().filter(|g| !run.text[g.start..g.end].trim().is_empty()).map(|g| g.x + g.w).fold(0.0, f32::max);
            let x = match spec.align.as_str() {
                "left" => 0.0,
                "right" => w as f32 - width,
                _ => (w as f32 - width) / 2.0,
            };
            let (start, end) = match (run.glyphs.iter().map(|g| g.start).min(), run.glyphs.iter().map(|g| g.end).max()) {
                (Some(a), Some(b)) => (at + a, at + b),
                _ => (at, at),
            };
            Line { glyphs: run.glyphs.to_vec(), x, baseline: 0.0, start, end, paragraph: run.line_i }
        })
        .collect();
    // A line holds the text up to where the next one starts (the space it broke at), or its paragraph's end, as Core
    // Text's lines do: the carets of every offset belong to a line.
    for i in 0..lines.len() {
        let end = match lines.get(i + 1) {
            Some(next) if next.paragraph == lines[i].paragraph => next.start,
            _ => paragraphs.get(lines[i].paragraph + 1).map_or(spec.text.len(), |next| next - 1),
        };
        lines[i].end = end.max(lines[i].start);
    }

    let spacing = (spec.line_spacing * s) as f32;
    let pitch = line_height + spacing;
    let content = pitch * (lines.len().max(1) - 1) as f32 + ascent + descent;
    let top = match spec.valign.as_str() {
        "top" => 0.0,
        "bottom" => h as f32 - content,
        _ => (h as f32 - content) / 2.0,
    };
    for (i, line) in lines.iter_mut().enumerate() {
        line.baseline = top + ascent + pitch * i as f32;
    }
    Laid { lines, ascent, descent, w, h }
}

/// Every glyph's outline as one path, its origin moved by `(dx, dy)`; none when there's nothing to draw.
fn glyph_path(fonts: &mut Fonts, laid: &Laid, dx: f32, dy: f32) -> Option<tiny_skia::Path> {
    let mut path = PathBuilder::new();
    for line in &laid.lines {
        for g in &line.glyphs {
            let key = g.physical((0.0, 0.0), 1.0).cache_key;
            let Some(commands) = fonts.glyphs.get_outline_commands(&mut fonts.system, key) else { continue };
            // Glyph outlines are y up from the baseline; the raster is y down.
            let ox = dx + line.x + g.x + g.font_size * g.x_offset;
            let oy = dy + line.baseline + g.y - g.font_size * g.y_offset;
            for c in commands {
                match *c {
                    Command::MoveTo(p) => path.move_to(ox + p.x, oy - p.y),
                    Command::LineTo(p) => path.line_to(ox + p.x, oy - p.y),
                    Command::QuadTo(c, p) => path.quad_to(ox + c.x, oy - c.y, ox + p.x, oy - p.y),
                    Command::CurveTo(a, b, p) => path.cubic_to(ox + a.x, oy - a.y, ox + b.x, oy - b.y, ox + p.x, oy - p.y),
                    Command::Close => path.close(),
                }
            }
        }
    }
    path.finish()
}

fn paint(rgba: [f64; 4]) -> Paint<'static> {
    let mut paint = Paint::default();
    let [r, g, b, a] = rgba.map(|v| v.clamp(0.0, 1.0) as f32);
    paint.set_color(Color::from_rgba(r, g, b, a).unwrap_or(Color::BLACK));
    paint.anti_alias = true;
    paint
}

fn pixmap(w: usize, h: usize) -> Result<Pixmap> {
    Pixmap::new(w.max(1) as u32, h.max(1) as u32).ok_or_else(|| Error::Source(format!("text raster {w}×{h} is too large")))
}

pub fn render(spec: &TextSpec) -> Result<Pixels> {
    let mut fonts = fonts().lock().unwrap_or_else(|e| e.into_inner());
    let laid = lay_out(&mut fonts, spec);
    let pad = (spec.pad() * spec.scale.max(0.01)).round();
    let (pw, ph) = (laid.w + 2 * pad as usize, laid.h + 2 * pad as usize);
    let mut out = pixmap(pw, ph)?;
    if let Some(path) = glyph_path(&mut fonts, &laid, pad as f32, pad as f32) {
        if let Some(o) = spec.outline.as_ref().filter(|_| pad > 0.0) {
            // Stroked opaque and composited once at the outline's alpha: stroked translucent, the strokes of
            // neighbouring letters (and a variable font's overlapping contours) add up into darker patches.
            let [r, g, b, a] = o.color;
            let mut layer = pixmap(pw, ph)?;
            // Centred on the glyphs' edges, so twice as wide as it reaches out; the fill covers the inner half.
            let stroke = Stroke { width: (2.0 * o.width * spec.scale.max(0.01)) as f32, line_join: LineJoin::Round, line_cap: LineCap::Round, ..Stroke::default() };
            layer.stroke_path(&path, &paint([r, g, b, 1.0]), &stroke, Transform::identity(), None);
            out.draw_pixmap(0, 0, layer.as_ref(), &PixmapPaint { opacity: a.clamp(0.0, 1.0) as f32, ..PixmapPaint::default() }, Transform::identity(), None);
        }
        out.fill_path(&path, &paint(spec.color), FillRule::Winding, Transform::identity(), None);
    }
    Ok(Pixels { width: pw as u32, height: ph as u32, data: out.take() })
}

/// Every font family installed, sorted, for the callout's font menu.
pub fn families() -> Vec<String> {
    let fonts = fonts().lock().unwrap_or_else(|e| e.into_inner());
    let mut names: Vec<String> =
        fonts.system.db().faces().filter_map(|f| f.families.first().map(|(name, _)| name.clone())).filter(|n| !n.starts_with('.')).collect();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup();
    names
}

/// One laid-out line, in box units with y down from the box's top: for drawing a caret and selection over
/// the text `render` draws.
#[derive(Debug, Clone, serde::Serialize)]
pub struct LineLayout {
    /// UTF-16 offsets into the text (as JavaScript counts), `end` exclusive.
    pub start: usize,
    pub end: usize,
    pub top: f64,
    pub bottom: f64,
    /// The caret's x before each offset from `start` to `end`.
    pub carets: Vec<f64>,
}

fn utf16(text: &str, byte: usize) -> usize {
    text[..byte.min(text.len())].encode_utf16().count()
}

/// Where the caret sits before byte `at` of a line: the start of the glyph holding it (a share of the way across a
/// ligature), else the line's end.
fn caret_x(line: &Line, paragraph: usize, at: usize) -> f32 {
    for g in &line.glyphs {
        let (a, b) = (paragraph + g.start, paragraph + g.end);
        if (a..b).contains(&at) {
            return line.x + g.x + g.w * (at - a) as f32 / (b - a).max(1) as f32;
        }
    }
    line.x + line.glyphs.iter().map(|g| g.x + g.w).fold(0.0, f32::max)
}

pub fn layout(spec: &TextSpec) -> Result<Vec<LineLayout>> {
    let mut fonts = fonts().lock().unwrap_or_else(|e| e.into_inner());
    let laid = lay_out(&mut fonts, spec);
    let s = spec.scale.max(0.01);
    let paragraphs = paragraph_starts(&spec.text);
    Ok(laid
        .lines
        .iter()
        .map(|line| {
            let paragraph = paragraphs.iter().rev().find(|&&p| p <= line.start).copied().unwrap_or(0);
            let mut carets = Vec::new();
            for (i, ch) in spec.text[line.start..line.end].char_indices() {
                let x = f64::from(caret_x(line, paragraph, line.start + i)) / s;
                carets.extend(std::iter::repeat_n(x, ch.len_utf16()));
            }
            carets.push(f64::from(caret_x(line, paragraph, line.end)) / s);
            LineLayout {
                start: utf16(&spec.text, line.start),
                end: utf16(&spec.text, line.end),
                top: f64::from(line.baseline - laid.ascent) / s,
                bottom: f64::from(line.baseline + laid.descent) / s,
                carets,
            }
        })
        .collect())
}

/// Polylines stroked with round caps and joins (sketch callouts).
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StrokeSpec {
    /// Points in box units, y down.
    pub lines: Vec<Vec<[f64; 2]>>,
    pub width: f64,
    pub height: f64,
    pub stroke_width: f64,
    /// Straight RGBA, 0–1.
    pub color: [f64; 4],
    /// Raster pixels per box unit.
    #[serde(default = "unit")]
    pub scale: f64,
}

pub fn render_strokes(spec: &StrokeSpec) -> Result<Pixels> {
    let s = spec.scale.max(0.01);
    let (w, h) = ((spec.width * s).round().max(1.0) as usize, (spec.height * s).round().max(1.0) as usize);
    let mut out = pixmap(w, h)?;
    let stroke = Stroke { width: (spec.stroke_width * s) as f32, line_cap: LineCap::Round, line_join: LineJoin::Round, ..Stroke::default() };
    for line in &spec.lines {
        let Some(first) = line.first() else { continue };
        let mut path = PathBuilder::new();
        path.move_to((first[0] * s) as f32, (first[1] * s) as f32);
        for p in &line[1..] {
            path.line_to((p[0] * s) as f32, (p[1] * s) as f32);
        }
        if line.len() == 1 {
            // A dot: a zero-length segment, drawn by its round caps.
            path.line_to((first[0] * s) as f32 + 0.01, (first[1] * s) as f32);
        }
        if let Some(path) = path.finish() {
            out.stroke_path(&path, &paint(spec.color), &stroke, Transform::identity(), None);
        }
    }
    Ok(Pixels { width: w as u32, height: h as u32, data: out.take() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(text: &str, outline: Option<Outline>) -> TextSpec {
        TextSpec {
            text: text.into(),
            font: "Helvetica Neue".into(),
            weight: 700.0,
            italic: false,
            size: 100.0,
            color: [1.0, 1.0, 1.0, 1.0],
            tracking: 0.0,
            line_spacing: 0.0,
            align: "center".into(),
            valign: "center".into(),
            width: 200.0,
            height: 200.0,
            scale: 1.0,
            outline,
        }
    }

    fn row(p: &Pixels, y: usize) -> Vec<[u8; 4]> {
        (0..p.width as usize).map(|x| p.data[(y * p.width as usize + x) * 4..][..4].try_into().unwrap()).collect()
    }

    #[test]
    fn text_is_drawn_in_the_middle_of_its_box() {
        let p = render(&spec("I", None)).unwrap();
        assert_eq!((p.width, p.height), (200, 200));
        let opaque: Vec<usize> = row(&p, 100).iter().enumerate().filter(|(_, px)| px[3] > 240).map(|(x, _)| x).collect();
        assert!(opaque.len() >= 10, "a bold I's stem: {} px", opaque.len());
        let middle = (opaque[0] + opaque[opaque.len() - 1]) / 2;
        assert!(middle.abs_diff(100) <= 3, "centred: {middle}");
    }

    #[test]
    fn an_outline_rings_the_glyphs_in_its_colour_and_widens_the_raster() {
        let plain = render(&spec("I", None)).unwrap();
        let outlined = render(&spec("I", Some(Outline { color: [1.0, 0.0, 0.0, 1.0], width: 6.0 }))).unwrap();
        assert_eq!((outlined.width, outlined.height), (212, 212));
        let before: Vec<_> = row(&plain, 100).into_iter().filter(|p| p[3] > 240).collect();
        let after: Vec<_> = row(&outlined, 106).into_iter().filter(|p| p[3] > 240).collect();
        let red = after.iter().filter(|p| p[0] > 240 && p[1] < 60).count();
        let white = after.iter().filter(|p| p[0] > 240 && p[1] > 240).count();
        assert!((9..=15).contains(&red), "{red} red pixels");
        assert!(white.abs_diff(before.len()) <= 2, "{white} white of {}", before.len());
    }

    #[test]
    fn a_translucent_outline_is_even_where_letters_outlines_overlap() {
        let mut two = spec("II", Some(Outline { color: [0.0, 0.0, 0.0, 0.5], width: 6.0 }));
        two.tracking = -4.0;
        let p = render(&two).unwrap();
        let r = row(&p, p.height as usize / 2);
        let white: Vec<usize> = (0..r.len()).filter(|&x| r[x][0] > 240).collect();
        let gap = white.windows(2).find(|w| w[1] - w[0] > 1).expect("two stems");
        let between: Vec<u8> = r[gap[0] + 1..gap[1]].iter().filter(|p| p[0] < 10 && p[3] > 0).map(|p| p[3]).collect();
        assert!(between.len() >= 4 && between.iter().all(|a| (120..=136).contains(a)), "{between:?} between the stems");
    }

    #[test]
    fn long_text_wraps_and_every_line_has_a_caret_per_utf16_offset() {
        let mut t = spec("Hello world, captions on Linux 👋", None);
        t.size = 40.0;
        let lines = layout(&t).unwrap();
        assert!(lines.len() >= 2, "wrapped: {} lines", lines.len());
        for l in &lines {
            assert_eq!(l.carets.len(), l.end - l.start + 1);
            assert!(l.carets.windows(2).all(|w| w[1] >= w[0] - 0.01), "carets go right: {:?}", l.carets);
            assert!(l.bottom > l.top);
        }
        assert!(lines.windows(2).all(|w| w[1].top > w[0].top && w[1].start == w[0].end));
        assert_eq!(lines.last().unwrap().end, t.text.encode_utf16().count());
    }

    #[test]
    fn right_and_left_alignment_reach_the_box_edges() {
        let mut t = spec("Hi", None);
        t.size = 40.0;
        t.align = "right".into();
        let right = layout(&t).unwrap()[0].carets.last().copied().unwrap();
        t.align = "left".into();
        let left = layout(&t).unwrap()[0].carets[0];
        assert!((right - 200.0).abs() < 1.0 && left.abs() < 0.01, "{left} … {right}");
    }

    #[test]
    fn the_installed_families_are_listed_once_each() {
        let names = families();
        assert!(!names.is_empty());
        assert!(names.windows(2).all(|w| w[0].to_lowercase() <= w[1].to_lowercase() && w[0] != w[1]));
    }

    /// Writes the same caption as Core Text and as this module draw it, side by side, to look at:
    /// `BEACON_TEXT_COMPARE=out.png cargo test -p beacon-render --lib compare -- --ignored`.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn compare_with_core_text() {
        let Ok(out) = std::env::var("BEACON_TEXT_COMPARE") else { return };
        let json = r#"{"text":"Captions on Linux, drawn like the Mac's","font":"Avenir Next","weight":700,"size":64,"color":[1,1,1,1],"width":900,"height":260,"outline":{"color":[0,0,0,0.8],"width":5}}"#;
        let mac = crate::text::render(&serde_json::from_str(json).unwrap()).unwrap();
        let linux = render(&serde_json::from_str(json).unwrap()).unwrap();
        let (w, h) = (mac.width as usize, mac.height as usize);
        let mut both = vec![0u8; w * 2 * h * 4];
        for y in 0..h {
            for (i, p) in [&mac, &linux].iter().enumerate() {
                for x in 0..w {
                    // Over mid grey, so the outline shows.
                    let src = &p.data[(y * w + x) * 4..][..4];
                    let a = u16::from(src[3]);
                    let dst = &mut both[(y * w * 2 + i * w + x) * 4..][..4];
                    for c in 0..3 {
                        dst[c] = (u16::from(src[c]) + 96 * (255 - a) / 255) as u8;
                    }
                    dst[3] = 255;
                }
            }
        }
        let file = std::fs::File::create(out).unwrap();
        let mut enc = png::Encoder::new(file, (w * 2) as u32, h as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.write_header().unwrap().write_image_data(&both).unwrap();
    }

    #[test]
    fn strokes_are_drawn_with_round_ends() {
        let p = render_strokes(&StrokeSpec { lines: vec![vec![[20.0, 50.0], [80.0, 50.0]]], width: 100.0, height: 100.0, stroke_width: 10.0, color: [1.0, 0.0, 0.0, 1.0], scale: 1.0 }).unwrap();
        let r = row(&p, 50);
        let red: Vec<usize> = (0..r.len()).filter(|&x| r[x][3] > 200).collect();
        assert!(red.first().unwrap().abs_diff(15) <= 1 && red.last().unwrap().abs_diff(84) <= 1, "{red:?}");
    }
}
