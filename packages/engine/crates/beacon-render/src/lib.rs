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
mod linux_text;

pub use preview::{Mark, Placement, Preview};
pub use render::Renderer;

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
