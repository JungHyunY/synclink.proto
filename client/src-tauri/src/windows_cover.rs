//! 모든 모니터를 검은 창으로 덮는다. 이 창은 화면 캡처에서 빠지고 클릭은 아래 창으로 지나간다.

use crate::input_capture::Bounds;
use crate::kvm_manager::get_virtual_screen_bounds;
use crate::screen_cover::Screen;
use std::sync::Once;
use windows::core::{w, PCWSTR};
use windows::Wdk::System::SystemServices::RtlGetVersion;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, VK_ESCAPE,
};
use windows::Win32::UI::WindowsAndMessaging::*;

/// Windows 10 2004. 그 전에는 창이 캡처에서 빠지지 않고 원격 화면까지 까매진다.
const FIRST_BUILD: u32 = 19041;
const CLASS: PCWSTR = w!("SyncLinkScreenCover");
const HOTKEY: i32 = 1;
const NOTICE: &str = "원격 작업 중이라 화면을 가렸습니다.\nCtrl + Alt + Esc를 누르면 화면이 다시 보입니다.";
const NOTICE_COLOR: COLORREF = COLORREF(0x0080_8080);

/// 창과 단축키는 만든 스레드에 묶이므로 한 스레드에서만 쓴다.
pub struct Cover {
    window: Option<HWND>,
}

impl Cover {
    pub fn new() -> Self {
        unsafe {
            let keys = MOD_CONTROL | MOD_ALT | MOD_NOREPEAT;
            if let Err(error) = RegisterHotKey(None, HOTKEY, keys, VK_ESCAPE.0 as u32) {
                eprintln!("⚠️ Ctrl+Alt+Esc cannot release the screen cover: {error}");
            }
        }
        Self { window: None }
    }

    /// 이미 있는 창은 다시 맨 위로 올리고 크기를 맞춘다.
    fn place(&mut self, over: &Bounds) -> windows::core::Result<()> {
        let window = match self.window {
            Some(window) => window,
            None => *self.window.insert(create_window()?),
        };
        let (width, height) = (over.max_x - over.min_x, over.max_y - over.min_y);
        unsafe {
            SetWindowPos(
                window,
                Some(HWND_TOPMOST),
                over.min_x as i32,
                over.min_y as i32,
                width as i32,
                height as i32,
                SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER,
            )
        }
    }
}

impl Screen for Cover {
    fn cover(&mut self) -> bool {
        if windows_build() < FIRST_BUILD {
            return false;
        }
        let placed = self.place(&get_virtual_screen_bounds());
        if let Err(error) = &placed {
            eprintln!("⚠️ Failed to cover the screen: {error}");
        }
        handle_messages();
        placed.is_ok()
    }

    fn release_pressed(&mut self) -> bool {
        handle_messages()
    }
}

impl Drop for Cover {
    fn drop(&mut self) {
        unsafe {
            if let Some(window) = self.window {
                let _ = DestroyWindow(window);
            }
            let _ = UnregisterHotKey(None, HOTKEY);
        }
    }
}

fn windows_build() -> u32 {
    let mut version = OSVERSIONINFOW { dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32, ..Default::default() };
    unsafe {
        let _ = RtlGetVersion(&mut version);
    }
    version.dwBuildNumber
}

fn create_window() -> windows::core::Result<HWND> {
    static REGISTER: Once = Once::new();
    REGISTER.call_once(|| unsafe {
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(on_message),
            lpszClassName: CLASS,
            hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0),
            ..Default::default()
        });
    });
    let style = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED;
    unsafe {
        let window = CreateWindowExW(style, CLASS, CLASS, WS_POPUP, 0, 0, 0, 0, None, None, None, None)?;
        let hidden_from_capture = SetLayeredWindowAttributes(window, COLORREF(0), 255, LWA_ALPHA)
            .and_then(|_| SetWindowDisplayAffinity(window, WDA_EXCLUDEFROMCAPTURE));
        if let Err(error) = hidden_from_capture {
            let _ = DestroyWindow(window);
            return Err(error);
        }
        Ok(window)
    }
}

/// 쌓인 메시지를 처리하고 해제 키가 있었는지 돌려준다.
fn handle_messages() -> bool {
    let mut released = false;
    let mut message = MSG::default();
    unsafe {
        while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
            released |= message.message == WM_HOTKEY;
            DispatchMessageW(&message);
        }
    }
    released
}

unsafe extern "system" fn on_message(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if message == WM_PAINT {
        paint_notice(window);
        return LRESULT(0);
    }
    DefWindowProcW(window, message, wparam, lparam)
}

/// 주 모니터 가운데에 안내를 적는다. 주 모니터는 늘 (0, 0)에서 시작한다.
unsafe fn paint_notice(window: HWND) {
    let mut paint = PAINTSTRUCT::default();
    let dc = BeginPaint(window, &mut paint);
    let mut own = RECT::default();
    let _ = GetWindowRect(window, &mut own);
    let (width, height) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
    let font = CreateFontW(
        -height / 45,
        0,
        0,
        0,
        FW_NORMAL.0 as i32,
        0,
        0,
        0,
        DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS,
        CLIP_DEFAULT_PRECIS,
        CLEARTYPE_QUALITY,
        0,
        w!("Malgun Gothic"),
    );
    let previous = SelectObject(dc, font.into());
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, NOTICE_COLOR);
    let top = height / 2 - own.top;
    let mut area = RECT { left: -own.left, top, right: width - own.left, bottom: top + height / 4 };
    let mut text: Vec<u16> = NOTICE.encode_utf16().collect();
    DrawTextW(dc, &mut text, &mut area, DT_CENTER | DT_NOPREFIX);
    SelectObject(dc, previous);
    let _ = DeleteObject(font.into());
    let _ = EndPaint(window, &paint);
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::POINT;

    #[test]
    fn the_cover_stays_out_of_captures_lets_clicks_through_and_goes_away() {
        let mut cover = Cover::new();
        // 시험하는 PC의 화면을 가리지 않도록 작은 창으로 한다.
        cover.place(&Bounds { min_x: 0.0, min_y: 300.0, max_x: 24.0, max_y: 324.0 }).unwrap();
        handle_messages();
        let window = cover.window.unwrap();
        unsafe {
            assert!(IsWindowVisible(window).as_bool());
            let mut affinity = 0;
            GetWindowDisplayAffinity(window, &mut affinity).unwrap();
            assert_eq!(affinity, WDA_EXCLUDEFROMCAPTURE.0);
            assert_ne!(WindowFromPoint(POINT { x: 12, y: 312 }), window);
            drop(cover);
            assert!(!IsWindow(Some(window)).as_bool());
        }
    }
}
