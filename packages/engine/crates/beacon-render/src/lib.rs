//! The compositor shared by export and the live preview: draws a `Scene` of
//! generic layers, running effect passes by name from WGSL loaded at runtime.

pub use beacon_decode::{set_tools_dir, tool};
pub mod preview;
#[cfg(target_os = "macos")]
mod cursor;
#[cfg(not(target_os = "macos"))]
#[path = "linux/cursor.rs"]
mod cursor;
mod gpu;
pub mod lut;
mod render;
pub mod scene;
pub mod sources;
#[cfg(target_os = "macos")]
pub mod encode;
#[cfg(not(target_os = "macos"))]
#[path = "linux/encode.rs"]
pub mod encode;
#[cfg(target_os = "macos")]
pub mod matte;
#[cfg(not(target_os = "macos"))]
#[path = "linux/matte.rs"]
pub mod matte;
#[cfg(target_os = "macos")]
mod surface;
#[cfg(not(target_os = "macos"))]
#[path = "linux/surface.rs"]
mod surface;
#[cfg(target_os = "macos")]
pub mod text;
#[cfg(not(target_os = "macos"))]
#[path = "linux/text.rs"]
pub mod text;
// Linux's text, built on a Mac only for its tests.
#[cfg(all(test, target_os = "macos"))]
#[path = "linux/text.rs"]
#[allow(dead_code)]
mod linux_text;

pub use preview::{Mark, Placement, Preview};
pub use render::Renderer;

/// Fonts registered while running (a Google font downloaded), counted: a renderer that sees it change draws its text
/// again, since text drawn before the font arrived was drawn in a stand-in.
pub static FONTS_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Font files fetched while Beacon runs (Google Fonts), one folder a family: `BEACON_FONTS`, set by Beacon before the
/// engine draws, so an export's worker process has them too.
pub fn downloaded_fonts() -> Vec<std::path::PathBuf> {
    let Some(dir) = std::env::var_os("BEACON_FONTS") else { return Vec::new() };
    let Ok(families) = std::fs::read_dir(dir) else { return Vec::new() };
    families
        .flatten()
        .filter_map(|f| std::fs::read_dir(f.path()).ok())
        .flat_map(|files| files.flatten().map(|e| e.path()))
        .filter(|p| matches!(p.extension().and_then(|e| e.to_str()), Some("ttf" | "otf")))
        .collect()
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("gpu: {0}")]
    Gpu(String),
    #[error("source: {0}")]
    Source(String),
    #[error("scene: {0}")]
    Scene(String),
    #[error("output: {0}")]
    Output(String),
}
