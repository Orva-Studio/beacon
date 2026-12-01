//! Text away from macOS: not drawn yet (Core Text has no Linux counterpart here; a cosmic-text port is next).
//! The specs are kept whole, so scenes with text still parse and fail only when the text is drawn.

use serde::Deserialize;

use crate::sources::Pixels;
use crate::{Error, Result};

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(transparent)]
pub struct TextSpec(serde_json::Value);

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(transparent)]
pub struct StrokeSpec(serde_json::Value);

#[derive(Debug, Clone, serde::Serialize)]
pub struct LineLayout {
    pub start: usize,
    pub end: usize,
    pub top: f64,
    pub bottom: f64,
    pub carets: Vec<f64>,
}

fn unsupported() -> Error {
    Error::Source("text isn't drawn on Linux yet (Core Text is macOS only)".into())
}

pub fn render(_: &TextSpec) -> Result<Pixels> {
    Err(unsupported())
}

pub fn render_strokes(_: &StrokeSpec) -> Result<Pixels> {
    Err(unsupported())
}

pub fn families() -> Vec<String> {
    Vec::new()
}

pub fn layout(_: &TextSpec) -> Result<Vec<LineLayout>> {
    Err(unsupported())
}
