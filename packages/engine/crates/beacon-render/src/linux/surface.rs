//! Zero-copy video frames are a VideoToolbox feature: away from macOS every frame is converted on the CPU.

use beacon_decode::Surface;

pub struct TextureCache;

impl TextureCache {
    pub fn new(_: &wgpu::Device) -> Option<Self> {
        None
    }

    pub fn planes(&self, _: &wgpu::Device, _: Surface) -> Option<(wgpu::Texture, wgpu::Texture)> {
        None
    }
}
