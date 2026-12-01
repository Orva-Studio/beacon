//! Cursors away from macOS: the recording's own bitmap, as macOS's vector cursors aren't there to redraw.

use crate::sources::Pixels;

pub fn sharp(_: &Pixels, _: f64, _: [f64; 2]) -> Option<Pixels> {
    None
}
