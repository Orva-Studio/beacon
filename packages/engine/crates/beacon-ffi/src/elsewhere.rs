//! The window's parts off a Mac (Beacon on a Linux server, with no window): the same exports as drag.rs and focus.rs,
//! so the TypeScript side loads one list of them everywhere.

use std::ffi::{c_char, c_void};
use std::ptr;

use crate::{c_string, guard};

/// No drag: no files.
#[unsafe(no_mangle)]
pub extern "C" fn beacon_drag_files() -> *mut c_char {
    guard(ptr::null_mut(), || c_string("[]".into()))
}

/// No window to give the keys back to.
///
/// # Safety
/// Any pointer: it isn't read.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn beacon_focus_page(_window: *mut c_void) {}
