//! Remove Background's matte uses Apple's Vision person segmentation: not available away from macOS.

use crate::{Error, Result};

pub fn make(_: &str, _: u32, _: &str, _: impl FnMut(f64)) -> Result<(u32, u32)> {
    Err(Error::Source("Remove Background needs Apple's Vision (macOS only)".into()))
}
