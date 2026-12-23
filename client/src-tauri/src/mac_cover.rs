//! 모든 모니터의 색 출력을 0으로 만든다. 모니터로 나가는 신호만 바뀌므로 캡처한 화면은 그대로다.
//! 앱이 꺼지면 macOS가 원래 색으로 되돌린다.

use crate::screen_cover::Screen;

const MAX_DISPLAYS: usize = 16;
const HID_SYSTEM_STATE: i32 = 1;
const ESCAPE: [u16; 1] = [53];
const CONTROL: [u16; 2] = [59, 62];
const OPTION: [u16; 2] = [58, 61];

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGGetOnlineDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayGammaTableCapacity(display: u32) -> u32;
    #[allow(clippy::too_many_arguments)]
    fn CGSetDisplayTransferByFormula(
        display: u32,
        red_min: f32,
        red_max: f32,
        red_gamma: f32,
        green_min: f32,
        green_max: f32,
        green_gamma: f32,
        blue_min: f32,
        blue_max: f32,
        blue_gamma: f32,
    ) -> i32;
    fn CGDisplayRestoreColorSyncSettings();
    fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
}

pub struct Cover;

impl Cover {
    pub fn new() -> Self {
        Self
    }
}

impl Screen for Cover {
    fn cover(&mut self) -> bool {
        let mut displays = [0u32; MAX_DISPLAYS];
        let mut count = 0;
        unsafe {
            if CGGetOnlineDisplayList(MAX_DISPLAYS as u32, displays.as_mut_ptr(), &mut count) != 0 || count == 0 {
                return false;
            }
            // 색 출력을 바꿀 수 없는 모니터는 성공했다고 답하고도 그대로 보일 수 있다.
            displays[..count as usize].iter().fold(true, |covered, &display| {
                CGDisplayGammaTableCapacity(display) > 0
                    && CGSetDisplayTransferByFormula(display, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0) == 0
                    && covered
            })
        }
    }

    fn release_pressed(&mut self) -> bool {
        let held = |keys: &[u16]| keys.iter().any(|&key| unsafe { CGEventSourceKeyState(HID_SYSTEM_STATE, key) });
        held(&ESCAPE) && held(&CONTROL) && held(&OPTION)
    }
}

impl Drop for Cover {
    fn drop(&mut self) {
        unsafe { CGDisplayRestoreColorSyncSettings() }
    }
}
