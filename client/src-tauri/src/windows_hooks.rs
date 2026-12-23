//! 키보드와 마우스 입력을 이 PC의 다른 프로그램보다 먼저 받는다. 필요한 동안에만 걸어 둔다.

use crate::input_capture::Verdict;
use crate::kvm_manager::{self, get_os_cursor_pos, get_virtual_screen_bounds};
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread;
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::{GetCurrentProcessId, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY,
    KEYEVENTF_KEYUP, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::*;

static KEYBOARD: Mutex<Option<Hook>> = Mutex::new(None);
static MOUSE: Mutex<Option<Hook>> = Mutex::new(None);

/// 훅은 메시지를 처리하는 스레드에 묶이므로 훅마다 스레드를 둔다.
struct Hook {
    thread: u32,
}

impl Hook {
    fn start(id: WINDOWS_HOOK_ID, procedure: HOOKPROC) -> Option<Self> {
        let (started, wait) = mpsc::channel();
        thread::spawn(move || unsafe {
            let mut message = MSG::default();
            let _ = PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE); // 메시지 큐를 만든다
            let hook = SetWindowsHookExW(id, procedure, None, 0);
            if let Err(error) = &hook {
                eprintln!("⚠️ Failed to install input hook: {error}");
            }
            let _ = started.send(hook.is_ok().then(|| GetCurrentThreadId()));
            if let Ok(hook) = hook {
                while GetMessageW(&mut message, None, 0, 0).0 > 0 {}
                let _ = UnhookWindowsHookEx(hook);
            }
        });
        wait.recv().ok().flatten().map(|thread| Self { thread })
    }
}

impl Drop for Hook {
    fn drop(&mut self) {
        unsafe {
            let _ = PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0));
        }
    }
}

pub fn listen(keyboard: bool, mouse: bool) {
    toggle(&KEYBOARD, keyboard, WH_KEYBOARD_LL, Some(on_keyboard));
    toggle(&MOUSE, mouse, WH_MOUSE_LL, Some(on_mouse));
}

fn toggle(slot: &Mutex<Option<Hook>>, wanted: bool, id: WINDOWS_HOOK_ID, procedure: HOOKPROC) {
    let mut slot = slot.lock().unwrap();
    if wanted && slot.is_none() {
        *slot = Hook::start(id, procedure);
    } else if !wanted {
        *slot = None;
    }
}

unsafe extern "system" fn on_keyboard(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let event = *(data.0 as *const KBDLLHOOKSTRUCT);
        // 다른 프로그램이 만든 입력은 건드리지 않는다.
        if !event.flags.contains(LLKHF_INJECTED) {
            let extended = event.flags.contains(LLKHF_EXTENDED);
            let pressed = !event.flags.contains(LLKHF_UP);
            let taken = kvm_manager::decide(|capture| {
                let session_keys = capture.session_keys;
                capture.session_keys = session_keys && is_our_window_in_front();
                let verdict = capture.key(event.vkCode, extended, pressed, |key| GetAsyncKeyState(key as i32) < 0);
                capture.session_keys = session_keys;
                verdict
            });
            if taken {
                return LRESULT(1);
            }
        }
    }
    CallNextHookEx(None, code, message, data)
}

unsafe extern "system" fn on_mouse(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let event = *(data.0 as *const MSLLHOOKSTRUCT);
        if event.flags & LLMHF_INJECTED == 0 {
            let taken = kvm_manager::decide(|capture| match message.0 as u32 {
                WM_MOUSEMOVE => match get_os_cursor_pos() {
                    Some(cursor) => {
                        capture.moved((event.pt.x as f64, event.pt.y as f64), cursor, &get_virtual_screen_bounds())
                    }
                    None => Verdict::Local,
                },
                WM_LBUTTONDOWN => capture.button("left", true),
                WM_LBUTTONUP => capture.button("left", false),
                WM_RBUTTONDOWN => capture.button("right", true),
                WM_RBUTTONUP => capture.button("right", false),
                WM_MBUTTONDOWN => capture.button("middle", true),
                WM_MBUTTONUP => capture.button("middle", false),
                WM_MOUSEWHEEL => capture.wheel((event.mouseData >> 16) as u16 as i16 as f64 / WHEEL_DELTA as f64),
                // 상대가 모르는 옆 버튼과 가로 휠은 이 PC에도 보내지 않는다.
                _ if capture.controlling() => Verdict::Kvm(None),
                _ => Verdict::Local,
            });
            if taken {
                return LRESULT(1);
            }
        }
    }
    CallNextHookEx(None, code, message, data)
}

fn is_our_window_in_front() -> bool {
    let mut process = 0;
    unsafe {
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut process));
        process == GetCurrentProcessId()
    }
}

/// 화살표나 Delete 같은 확장 키. 표시 없이 보내면 숫자패드 키로 처리되어 Shift와 함께 쓸 때 선택이 되지 않는다.
fn extended_key(key: rdev::Key) -> Option<u16> {
    use rdev::Key::*;
    Some(match key {
        PageUp => 0x21,
        PageDown => 0x22,
        End => 0x23,
        Home => 0x24,
        LeftArrow => 0x25,
        UpArrow => 0x26,
        RightArrow => 0x27,
        DownArrow => 0x28,
        Insert => 0x2D,
        Delete => 0x2E,
        MetaLeft => 0x5B,
        MetaRight => 0x5C,
        ControlRight => 0xA3,
        _ => return None,
    })
}

/// 확장 키면 보내고 true를 돌려준다.
pub fn send_extended_key(key: rdev::Key, pressed: bool) -> bool {
    let Some(code) = extended_key(key) else { return false };
    let released = if pressed { KEYBD_EVENT_FLAGS(0) } else { KEYEVENTF_KEYUP };
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(code), dwFlags: KEYEVENTF_EXTENDEDKEY | released, ..Default::default() },
        },
    };
    unsafe { SendInput(&[input], std::mem::size_of::<INPUT>() as i32) == 1 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::input_capture::{Bounds, Edge};

    #[test]
    fn hooks_can_be_installed_and_removed() {
        let hook = Hook::start(WH_KEYBOARD_LL, Some(on_keyboard));
        assert!(hook.is_some());
        drop(hook);
        assert!(Hook::start(WH_MOUSE_LL, Some(on_mouse)).is_some());
    }

    #[test]
    fn input_is_kept_from_this_pc_only_while_controlling() {
        const F24: u32 = 0x87;
        let press = |flags| unsafe {
            let event = KBDLLHOOKSTRUCT { vkCode: F24, flags, ..Default::default() };
            on_keyboard(HC_ACTION as i32, WPARAM(WM_KEYDOWN as usize), LPARAM(&event as *const _ as isize)).0 != 0
        };
        let scroll = || unsafe {
            let event = MSLLHOOKSTRUCT { mouseData: 120 << 16, ..Default::default() };
            on_mouse(HC_ACTION as i32, WPARAM(WM_MOUSEWHEEL as usize), LPARAM(&event as *const _ as isize)).0 != 0
        };
        assert!(!press(KBDLLHOOKSTRUCT_FLAGS(0)) && !scroll());
        kvm_manager::decide(|capture| {
            capture.set_edge(Some(Edge::Right));
            let screen = Bounds { min_x: 0.0, min_y: 0.0, max_x: 100.0, max_y: 100.0 };
            capture.moved((99.0, 50.0), (98.0, 50.0), &screen);
            Verdict::Local
        });
        assert!(press(KBDLLHOOKSTRUCT_FLAGS(0)) && scroll());
        assert!(!press(LLKHF_INJECTED));
        kvm_manager::release_control(None);
        assert!(!scroll());
    }
}
