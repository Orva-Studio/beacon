//! The native encoder is VideoToolbox through AVAssetWriter: away from macOS, exports go to ffmpeg
//! (`Output::Video`) instead, and asking for `Output::Encode` is an error.

use crate::render::Renderer;
use crate::scene::Encode;
use crate::{Error, Result};

pub struct Encoder;

impl Encoder {
    pub fn new(_: &Renderer, _: &Encode) -> Result<Self> {
        Err(Error::Output("the native encoder is macOS only: export through ffmpeg (Output::Video)".into()))
    }

    pub fn frame(&mut self, _: &Renderer, _: wgpu::CommandEncoder) -> Result<()> {
        unreachable!()
    }

    pub fn finish(self, _: &Renderer) -> Result<()> {
        unreachable!()
    }
}
