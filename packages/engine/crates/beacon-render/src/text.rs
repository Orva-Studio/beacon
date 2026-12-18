//! Text for callouts, laid out and rasterized with Core Text so it uses the
//! system's fonts, and the fonts Beacon ships (`packages/engine/fonts`).

use core_foundation::attributed_string::CFMutableAttributedString;
use core_foundation::base::{CFRange, TCFType};
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_graphics::color::CGColor;
use core_graphics::geometry::{CGPoint, CGRect, CGSize};
use core_graphics::path::CGPath;
use core_text::font::{self, CTFont};
use core_text::font_collection;
use core_text::font_descriptor::{SymbolicTraitAccessors, TraitAccessors};
use core_text::framesetter::CTFramesetter;
use core_text::string_attributes::{
    kCTFontAttributeName, kCTForegroundColorAttributeName, kCTKernAttributeName, kCTStrokeColorAttributeName, kCTStrokeWidthAttributeName,
};
use serde::Deserialize;
use std::path::PathBuf;
use std::sync::Once;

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

/// CSS weight → Core Text's normalized weight (-1…1); Apple's NSFontWeight values.
fn ct_weight(css: f64) -> f64 {
    const TABLE: [(f64, f64); 9] =
        [(100.0, -0.8), (200.0, -0.6), (300.0, -0.4), (400.0, 0.0), (500.0, 0.23), (600.0, 0.3), (700.0, 0.4), (800.0, 0.56), (900.0, 0.62)];
    let i = TABLE.partition_point(|(w, _)| *w < css).clamp(1, TABLE.len() - 1);
    let ((w0, v0), (w1, v1)) = (TABLE[i - 1], TABLE[i]);
    v0 + (v1 - v0) * ((css - w0) / (w1 - w0)).clamp(0.0, 1.0)
}

/// What a family that isn't installed (a project made on another Mac) is drawn in: every Mac has it.
const FALLBACK: &str = "Helvetica Neue";

#[link(name = "CoreText", kind = "framework")]
unsafe extern "C" {
    fn CTFontManagerRegisterFontsForURL(url: core_foundation::url::CFURLRef, scope: u32, error: *mut core_foundation::error::CFErrorRef) -> bool;
}
const SCOPE_PROCESS: u32 = 1;

/// The fonts Beacon ships: the app's engine folder's `fonts` (beside its tools), else the repo's.
fn fonts_dir() -> PathBuf {
    let bundled = beacon_decode::tool("fonts");
    if bundled.is_dir() { bundled } else { PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../fonts")) }
}

fn register_file(path: &std::path::Path) -> bool {
    let Some(url) = core_foundation::url::CFURL::from_path(path, false) else { return false };
    // A font already registered (another engine in the process) fails harmlessly.
    unsafe { CTFontManagerRegisterFontsForURL(url.as_concrete_TypeRef(), SCOPE_PROCESS, std::ptr::null_mut()) }
}

/// Makes Beacon's own fonts, and those downloaded before (crate::downloaded_fonts), usable in this process, once,
/// before any font is looked up or listed.
fn register_bundled() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let bundled = std::fs::read_dir(fonts_dir()).into_iter().flatten().flatten().map(|e| e.path());
        for path in bundled.chain(crate::downloaded_fonts()) {
            if matches!(path.extension().and_then(|e| e.to_str()), Some("ttf" | "otf")) {
                register_file(&path);
            }
        }
    });
}

/// A font file fetched while Beacon runs, usable from now on; text drawn before is drawn again.
pub fn register_font(path: &std::path::Path) -> bool {
    register_bundled();
    let ok = register_file(path);
    crate::FONTS_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    ok
}

/// The family member closest to the wanted weight and slant.
fn find_font(spec: &TextSpec, size: f64) -> Result<CTFont> {
    register_bundled();
    let faces = |name: &str| font_collection::create_for_family(name).and_then(|c| c.get_descriptors()).filter(|d| !d.is_empty());
    let family = faces(&spec.font).or_else(|| faces(FALLBACK)).ok_or_else(|| Error::Source(format!("font \"{}\" is not installed", spec.font)))?;
    let want = ct_weight(spec.weight);
    let best = family
        .iter()
        .min_by(|a, b| {
            let score = |d: &core_text::font_descriptor::CTFontDescriptor| {
                let t = d.traits();
                (t.normalized_weight() - want).abs() + if t.symbolic_traits().is_italic() != spec.italic { 10.0 } else { 0.0 }
            };
            score(a).total_cmp(&score(b))
        })
        .ok_or_else(|| Error::Source(format!("font \"{}\" has no faces", spec.font)))?;
    Ok(font::new_from_descriptor(&best, size))
}

/// Core Text's lines for a spec, each with where `render` draws it: x of its start and its baseline, in
/// raster pixels with y up from the box's bottom.
struct Laid {
    lines: Vec<core_text::line::CTLine>,
    at: Vec<(f64, f64)>,
    w: usize,
    h: usize,
}

/// `outline`: lay the text out to stroke its glyphs' edges in that colour instead of filling them.
fn lay_out(spec: &TextSpec, outline: Option<&Outline>) -> Result<Laid> {
    let s = spec.scale.max(0.01);
    let (w, h) = ((spec.width * s).round().max(1.0) as usize, (spec.height * s).round().max(1.0) as usize);
    let font = find_font(spec, spec.size * s)?;

    let mut string = CFMutableAttributedString::new();
    string.replace_str(&CFString::new(&spec.text), CFRange::init(0, 0));
    let range = CFRange::init(0, string.char_len());
    let [r, g, b, a] = spec.color;
    unsafe {
        string.set_attribute(range, kCTFontAttributeName, &font);
        string.set_attribute(range, kCTForegroundColorAttributeName, &CGColor::rgb(r, g, b, a));
        if spec.tracking != 0.0 {
            string.set_attribute(range, kCTKernAttributeName, &CFNumber::from(spec.tracking * s));
        }
        if let Some(o) = outline {
            let [r, g, b, a] = o.color;
            string.set_attribute(range, kCTStrokeColorAttributeName, &CGColor::rgb(r, g, b, a));
            // A percentage of the font size, positive to stroke only; the stroke is centred on the edge, so twice as wide.
            string.set_attribute(range, kCTStrokeWidthAttributeName, &CFNumber::from(200.0 * o.width / spec.size.max(1e-3)));
        }
    }

    let framesetter = CTFramesetter::new_with_attributed_string(string.as_concrete_TypeRef());
    // Lay out in a very tall box so nothing is dropped; vertical alignment is ours.
    let tall = 1.0e6;
    let path = CGPath::from_rect(CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(w as f64, tall)), None);
    let frame = framesetter.create_frame(CFRange::init(0, 0), &path);
    let lines: Vec<_> = frame.get_lines().to_vec();
    let origins = frame.get_line_origins(CFRange::init(0, 0));
    let mut at = Vec::with_capacity(lines.len());
    if let (Some(first), Some(last)) = (lines.first(), lines.last()) {
        let top = origins[0].y + first.get_typographic_bounds().ascent;
        let bottom = origins[origins.len() - 1].y - last.get_typographic_bounds().descent;
        let spacing = spec.line_spacing * s;
        let content = top - bottom + spacing * (lines.len() as f64 - 1.0);
        // Moves the laid-out block (y up) so its top lands where the alignment wants it.
        let shift = match spec.valign.as_str() {
            "top" => h as f64 - top,
            "bottom" => content - top,
            _ => (h as f64 + content) / 2.0 - top,
        };
        for (i, (line, origin)) in lines.iter().zip(origins.iter()).enumerate() {
            let width = line.get_typographic_bounds().width - trailing_space(line);
            let x = match spec.align.as_str() {
                "left" => 0.0,
                "right" => w as f64 - width,
                _ => (w as f64 - width) / 2.0,
            };
            at.push((x, origin.y + shift - spacing * i as f64));
        }
    }
    Ok(Laid { lines, at, w, h })
}

pub fn render(spec: &TextSpec) -> Result<Pixels> {
    let Laid { lines, at, w, h } = lay_out(spec, None)?;
    let pad = (spec.pad() * spec.scale.max(0.01)).round();
    let (pw, ph) = (w + 2 * pad as usize, h + 2 * pad as usize);
    let mut data = vec![0u8; pw * ph * 4];
    let ctx = crate::cursor::bitmap(&mut data, pw, ph);
    ctx.set_should_antialias(true);
    ctx.set_allows_font_smoothing(false);
    // Filled glyphs would snap to a quarter pixel and an outline (a stroked path) wouldn't: off by up to a pixel, the
    // outline thin on one side of a letter and thick on the other.
    ctx.set_allows_font_subpixel_quantization(false);
    ctx.set_should_subpixel_quantize_fonts(false);
    ctx.set_line_join(core_graphics::context::CGLineJoin::CGLineJoinRound);
    let draw = |lines: &[core_text::line::CTLine], at: &[(f64, f64)]| {
        for (line, (x, y)) in lines.iter().zip(at) {
            ctx.set_text_position(x + pad, y + pad);
            line.draw(&ctx);
        }
    };
    if let Some(o) = spec.outline.as_ref().filter(|_| pad > 0.0) {
        // Stroked opaque and composited once at the outline's alpha: stroked translucent, the strokes of
        // neighbouring letters (and a variable font's overlapping contours) add up into darker patches.
        let [r, g, b, a] = o.color;
        let stroked = lay_out(spec, Some(&Outline { color: [r, g, b, 1.0], width: o.width }))?;
        let raw = foreign_types::ForeignType::as_ptr(&ctx) as *mut std::ffi::c_void;
        ctx.set_alpha(a);
        unsafe { CGContextBeginTransparencyLayer(raw, std::ptr::null()) };
        ctx.set_alpha(1.0);
        draw(&stroked.lines, &stroked.at);
        unsafe { CGContextEndTransparencyLayer(raw) };
        ctx.set_alpha(1.0);
    }
    draw(&lines, &at);
    drop(ctx);
    Ok(Pixels { width: pw as u32, height: ph as u32, data })
}

/// Every font family installed, sorted, for the callout's font menu.
pub fn families() -> Vec<String> {
    register_bundled();
    let mut names: Vec<String> = font_collection::get_family_names().iter().map(|n| n.to_string()).filter(|n| !n.starts_with('.')).collect();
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

pub fn layout(spec: &TextSpec) -> Result<Vec<LineLayout>> {
    let Laid { lines, at, h, .. } = lay_out(spec, None)?;
    let s = spec.scale.max(0.01);
    Ok(lines
        .iter()
        .zip(at)
        .map(|(line, (x, y))| {
            let r = unsafe { CTLineGetStringRange(line.as_concrete_TypeRef()) };
            let (start, end) = (r.location as usize, (r.location + r.length) as usize);
            let b = line.get_typographic_bounds();
            let carets = (start..=end)
                .map(|i| (x + unsafe { CTLineGetOffsetForStringIndex(line.as_concrete_TypeRef(), i as isize, std::ptr::null_mut()) }) / s)
                .collect();
            LineLayout { start, end, top: (h as f64 - (y + b.ascent)) / s, bottom: (h as f64 - (y - b.descent)) / s, carets }
        })
        .collect())
}

fn trailing_space(line: &core_text::line::CTLine) -> f64 {
    unsafe { CTLineGetTrailingWhitespaceWidth(line.as_concrete_TypeRef()) }
}

unsafe extern "C" {
    fn CTLineGetTrailingWhitespaceWidth(line: core_text::line::CTLineRef) -> f64;
    fn CTLineGetStringRange(line: core_text::line::CTLineRef) -> CFRange;
    fn CTLineGetOffsetForStringIndex(line: core_text::line::CTLineRef, index: isize, secondary: *mut f64) -> f64;
    fn CGContextBeginTransparencyLayer(ctx: *mut std::ffi::c_void, aux: *const std::ffi::c_void);
    fn CGContextEndTransparencyLayer(ctx: *mut std::ffi::c_void);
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
    use core_graphics::context::{CGLineCap, CGLineJoin};
    let s = spec.scale.max(0.01);
    let (w, h) = ((spec.width * s).round().max(1.0) as usize, (spec.height * s).round().max(1.0) as usize);
    let mut data = vec![0u8; w * h * 4];
    let ctx = crate::cursor::bitmap(&mut data, w, h);
    ctx.set_should_antialias(true);
    ctx.set_line_cap(CGLineCap::CGLineCapRound);
    ctx.set_line_join(CGLineJoin::CGLineJoinRound);
    ctx.set_line_width(spec.stroke_width * s);
    let [r, g, b, a] = spec.color;
    ctx.set_rgb_stroke_color(r, g, b, a);
    for line in &spec.lines {
        let Some(first) = line.first() else { continue };
        ctx.begin_path();
        // Core Graphics is y up.
        ctx.move_to_point(first[0] * s, h as f64 - first[1] * s);
        for p in &line[1..] {
            ctx.add_line_to_point(p[0] * s, h as f64 - p[1] * s);
        }
        ctx.stroke_path();
    }
    drop(ctx);
    Ok(Pixels { width: w as u32, height: h as u32, data })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(outline: Option<Outline>) -> TextSpec {
        TextSpec {
            text: "I".into(),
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

    /// Opaque pixels along the middle row, left to right.
    fn middle_row(p: &Pixels) -> Vec<[u8; 4]> {
        let y = p.height as usize / 2;
        (0..p.width as usize).map(|x| p.data[(y * p.width as usize + x) * 4..][..4].try_into().unwrap()).filter(|px: &[u8; 4]| px[3] > 240).collect()
    }

    #[test]
    fn an_outline_rings_the_glyphs_in_its_colour_and_widens_the_raster() {
        let plain = render(&spec(None)).unwrap();
        assert_eq!((plain.width, plain.height), (200, 200));
        let outlined = render(&spec(Some(Outline { color: [1.0, 0.0, 0.0, 1.0], width: 6.0 }))).unwrap();
        assert_eq!((outlined.width, outlined.height), (212, 212));
        let (before, after) = (middle_row(&plain), middle_row(&outlined));
        // About 6 px of red (Core Text's generic RGB lands near [255, 38, 0]) on each side of the stem, the white stem as wide as before.
        let red = after.iter().filter(|p| p[0] > 240 && p[1] < 60).count();
        let white = after.iter().filter(|p| p[0] > 240 && p[1] > 240).count();
        assert!((9..=15).contains(&red), "{red} red pixels");
        assert!(white.abs_diff(before.len()) <= 2, "{white} white of {}", before.len());
        assert!(after.first().unwrap()[1] < 60 && after.last().unwrap()[1] < 60);
    }

    /// Runs of red (the outline) along a row or column of pixels, as (start, length).
    fn red_runs(px: impl Iterator<Item = [u8; 4]>) -> Vec<(usize, usize)> {
        let mut runs: Vec<(usize, usize)> = vec![];
        for (i, p) in px.enumerate() {
            let red = p[3] > 200 && p[0] > 200 && p[1] < 90;
            match runs.last_mut() {
                Some((s, n)) if red && *s + *n == i => *n += 1,
                _ if red => runs.push((i, 1)),
                _ => {}
            }
        }
        runs
    }

    #[test]
    fn an_outline_is_as_thick_on_every_side_of_every_letter() {
        // Two centred lines of stems, wide enough that a whole line's offset would show.
        let mut s = spec(Some(Outline { color: [1.0, 0.0, 0.0, 1.0], width: 8.0 }));
        (s.text, s.width, s.height, s.size) = ("IIIIIIII IIIIIIII\nIIIIII".into(), 1400.0, 400.0, 120.0);
        let p = render(&s).unwrap();
        let (w, h) = (p.width as usize, p.height as usize);
        let at = |x: usize, y: usize| -> [u8; 4] { p.data[(y * w + x) * 4..][..4].try_into().unwrap() };
        for y in [h * 3 / 10, h * 7 / 10] {
            let runs = red_runs((0..w).map(|x| at(x, y)));
            assert!(runs.len() >= 12, "{} runs on row {y}", runs.len());
            // Each stem: the red before it as wide as the red after it.
            for pair in runs.chunks(2) {
                if let [l, r] = pair {
                    assert!(l.1.abs_diff(r.1) <= 1, "row {y}: {} px left of a stem, {} px right: {runs:?}", l.1, r.1);
                }
            }
        }
        let x = red_runs((0..w).map(|x| at(x, h * 3 / 10)))[0].0 + 12;
        let runs = red_runs((0..h).map(|y| at(x, y)));
        assert!(runs.len() >= 2 && runs[0].1.abs_diff(runs[1].1) <= 1, "above and below a stem: {runs:?}");
    }

    #[test]
    fn a_translucent_outline_is_even_where_letters_outlines_overlap() {
        let mut two = spec(Some(Outline { color: [0.0, 0.0, 0.0, 0.5], width: 6.0 }));
        two.text = "II".into();
        two.tracking = -4.0;
        let p = render(&two).unwrap();
        let y = p.height as usize / 2;
        let row: Vec<[u8; 4]> = (0..p.width as usize).map(|x| p.data[(y * p.width as usize + x) * 4..][..4].try_into().unwrap()).collect();
        let white: Vec<usize> = (0..row.len()).filter(|&x| row[x][0] > 240).collect();
        let gap = white.windows(2).find(|w| w[1] - w[0] > 1).expect("two stems");
        // Between the stems both letters' outlines cover the same pixels; the outline is still 50%, not 75%.
        let outline: Vec<u8> = row[gap[0] + 1..gap[1]].iter().filter(|p| p[0] < 10).map(|p| p[3]).collect();
        assert!(outline.len() >= 4 && outline.iter().all(|a| (120..=136).contains(a)), "{:?} between the stems", &row[gap[0]..=gap[1]]);
    }

    /// Beacon ships Inter (fonts/): listed and drawn on a Mac without it, each weight of its one variable file its own.
    #[test]
    fn inter_ships_with_beacon_and_its_weights_differ() {
        assert!(families().iter().any(|f| f == "Inter"), "Inter isn't among the fonts");
        let ink = |font: &str, weight: f64| {
            let mut s = spec(None);
            s.text = "Wag".into();
            s.font = font.into();
            s.weight = weight;
            s.width = 400.0;
            render(&s).unwrap().data.chunks(4).map(|p| p[3] as u64).sum::<u64>()
        };
        let (regular, bold) = (ink("Inter", 400.0), ink("Inter", 700.0));
        assert!(bold as f64 > regular as f64 * 1.2, "Inter Bold {bold} against Regular {regular}");
        assert_ne!(regular, ink("Helvetica Neue", 400.0), "Inter drew as the fallback");
    }

    #[test]
    fn a_transparent_outline_draws_nothing_and_adds_no_pad() {
        let none = spec(Some(Outline { color: [0.0, 0.0, 0.0, 0.0], width: 6.0 }));
        assert_eq!(none.pad(), 0.0);
        assert_eq!(render(&none).unwrap().data, render(&spec(None)).unwrap().data);
    }
}
