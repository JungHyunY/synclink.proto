//! macOS 마우스 입력. rdev는 가운데 버튼과 클릭 횟수를 보내지 못해 CoreGraphics를 직접 쓴다.

use crate::click_count::ClickCounter;
use rdev::Button;
use std::ffi::c_void;
use std::sync::Mutex;
use std::time::Instant;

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
    fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
    fn CGEventPost(tap: u32, event: *mut c_void);
    fn CFRelease(cf: *mut c_void);
}

const HID_EVENT_TAP: u32 = 0;
const CLICK_STATE_FIELD: u32 = 1; // kCGMouseEventClickState
const MOUSE_MOVED: u32 = 5;

/// 버튼별 CGEventType과 CGMouseButton 번호.
#[derive(Clone, Copy)]
struct ButtonEvents {
    down: u32,
    up: u32,
    dragged: u32,
    number: u32,
}

fn events_of(button: Button) -> ButtonEvents {
    match button {
        Button::Right => ButtonEvents { down: 3, up: 4, dragged: 7, number: 1 },
        Button::Middle => ButtonEvents { down: 25, up: 26, dragged: 27, number: 2 },
        _ => ButtonEvents { down: 1, up: 2, dragged: 6, number: 0 },
    }
}

struct Pointer {
    clicks: ClickCounter,
    /// 누르고 있는 버튼과 그 클릭 횟수.
    held: Option<(ButtonEvents, i64)>,
}

static POINTER: Mutex<Pointer> = Mutex::new(Pointer { clicks: ClickCounter::new(), held: None });

/// 버튼을 누른 상태면 끌기, 아니면 이동 이벤트를 보낸다.
pub fn move_to(x: f64, y: f64) {
    match POINTER.lock().unwrap().held {
        Some((events, clicks)) => post(events.dragged, events.number, clicks, x, y),
        None => post(MOUSE_MOVED, 0, 0, x, y),
    }
}

pub fn press(button: Button, (x, y): (f64, f64)) {
    let mut pointer = POINTER.lock().unwrap();
    let events = events_of(button);
    let clicks = pointer.clicks.press(events.number, x, y, Instant::now());
    pointer.held = Some((events, clicks));
    post(events.down, events.number, clicks, x, y);
}

pub fn release(button: Button, (x, y): (f64, f64)) {
    let clicks = POINTER.lock().unwrap().held.take().map_or(1, |(_, clicks)| clicks);
    let events = events_of(button);
    post(events.up, events.number, clicks, x, y);
}

fn post(event_type: u32, button: u32, clicks: i64, x: f64, y: f64) {
    unsafe {
        let event = CGEventCreateMouseEvent(std::ptr::null(), event_type, CGPoint { x, y }, button);
        if !event.is_null() {
            CGEventSetIntegerValueField(event, CLICK_STATE_FIELD, clicks);
            CGEventPost(HID_EVENT_TAP, event);
            CFRelease(event);
        }
    }
}
