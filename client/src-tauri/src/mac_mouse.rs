//! macOS 마우스 입력.

use crate::{IS_MOUSE_DOWN, MOUSE_BUTTON_STATE};
use std::ffi::c_void;
use std::sync::atomic::Ordering;

#[repr(C)]
struct CGPoint {
    x: f64,
    y: f64,
}

extern "C" {
    fn CGEventCreateMouseEvent(
        source: *const c_void,
        mouse_type: u32,
        mouse_cursor_position: CGPoint,
        mouse_button: u32,
    ) -> *mut c_void;
    fn CGEventPost(tap: u32, event: *mut c_void);
    fn CFRelease(cf: *mut c_void);
}

const HID_EVENT_TAP: u32 = 0;
const MOUSE_MOVED: u32 = 5;
const LEFT_DRAGGED: u32 = 6;
const RIGHT_DRAGGED: u32 = 7;
const OTHER_DRAGGED: u32 = 27;

/// 버튼을 누른 상태면 끌기, 아니면 이동 이벤트를 보낸다.
pub fn move_to(x: f64, y: f64) {
    let (event_type, button) = if IS_MOUSE_DOWN.load(Ordering::SeqCst) {
        match MOUSE_BUTTON_STATE.load(Ordering::SeqCst) {
            2 => (RIGHT_DRAGGED, 1),
            3 => (OTHER_DRAGGED, 2),
            _ => (LEFT_DRAGGED, 0),
        }
    } else {
        (MOUSE_MOVED, 0)
    };
    unsafe {
        let event = CGEventCreateMouseEvent(std::ptr::null(), event_type, CGPoint { x, y }, button);
        if !event.is_null() {
            CGEventPost(HID_EVENT_TAP, event);
            CFRelease(event);
        }
    }
}
