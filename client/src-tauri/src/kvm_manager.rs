use crate::input_capture::{Bounds, Capture, Edge, Message, RemotePointer, Step, Verdict};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
#[repr(C)]
struct WinPoint {
    x: i32,
    y: i32,
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
extern "system" {
    fn GetCursorPos(lpPoint: *mut WinPoint) -> i32;
    fn SetCursorPos(X: i32, Y: i32) -> i32;
    fn GetSystemMetrics(nIndex: i32) -> i32;
}

#[cfg(target_os = "windows")]
const SM_CXSCREEN: i32 = 0;
#[cfg(target_os = "windows")]
const SM_CYSCREEN: i32 = 1;
#[cfg(target_os = "windows")]
const SM_XVIRTUALSCREEN: i32 = 76;
#[cfg(target_os = "windows")]
const SM_YVIRTUALSCREEN: i32 = 77;
#[cfg(target_os = "windows")]
const SM_CXVIRTUALSCREEN: i32 = 78;
#[cfg(target_os = "windows")]
const SM_CYVIRTUALSCREEN: i32 = 79;

#[cfg(target_os = "macos")]
#[repr(C)]
struct MacPoint {
    x: f64,
    y: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct MacRect {
    origin: MacPoint,
    size: MacPoint,
}

#[cfg(target_os = "macos")]
extern "C" {
    fn CGEventCreate(source: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    fn CGEventGetLocation(event: *mut std::ffi::c_void) -> MacPoint;
    fn CFRelease(cf: *mut std::ffi::c_void);
    fn CGWarpMouseCursorPosition(newCursorPosition: MacPoint) -> i32;
    fn CGGetActiveDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(display: u32) -> MacRect;
}

pub fn get_virtual_screen_bounds() -> Bounds {
    #[cfg(target_os = "windows")]
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        if vw > 0 && vh > 0 {
            return Bounds {
                min_x: vx as f64,
                min_y: vy as f64,
                max_x: (vx + vw) as f64,
                max_y: (vy + vh) as f64,
            };
        }
        let w = GetSystemMetrics(SM_CXSCREEN);
        let h = GetSystemMetrics(SM_CYSCREEN);
        if w > 0 && h > 0 {
            return Bounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: w as f64,
                max_y: h as f64,
            };
        }
    }
    #[cfg(target_os = "macos")]
    unsafe {
        let mut displays = [0u32; 16];
        let mut count = 0;
        CGGetActiveDisplayList(displays.len() as u32, displays.as_mut_ptr(), &mut count);
        let all = displays[..count as usize].iter().map(|display| {
            let MacRect { origin, size } = CGDisplayBounds(*display);
            Bounds { min_x: origin.x, min_y: origin.y, max_x: origin.x + size.x, max_y: origin.y + size.y }
        });
        let union = all.reduce(|a, b| Bounds {
            min_x: a.min_x.min(b.min_x),
            min_y: a.min_y.min(b.min_y),
            max_x: a.max_x.max(b.max_x),
            max_y: a.max_y.max(b.max_y),
        });
        if let Some(bounds) = union {
            return bounds;
        }
    }
    Bounds {
        min_x: 0.0,
        min_y: 0.0,
        max_x: 1920.0,
        max_y: 1080.0,
    }
}

pub fn get_os_cursor_pos() -> Option<(f64, f64)> {
    #[cfg(target_os = "windows")]
    unsafe {
        let mut pt = WinPoint { x: 0, y: 0 };
        if GetCursorPos(&mut pt) != 0 {
            Some((pt.x as f64, pt.y as f64))
        } else {
            None
        }
    }
    #[cfg(target_os = "macos")]
    unsafe {
        let ev = CGEventCreate(std::ptr::null_mut());
        if !ev.is_null() {
            let pt = CGEventGetLocation(ev);
            CFRelease(ev);
            Some((pt.x, pt.y))
        } else {
            None
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    None
}

pub fn set_os_cursor_pos(x: f64, y: f64) {
    #[cfg(target_os = "windows")]
    unsafe {
        SetCursorPos(x as i32, y as i32);
    }
    #[cfg(target_os = "macos")]
    unsafe {
        CGWarpMouseCursorPosition(MacPoint { x, y });
    }
}

/// 이 PC의 입력을 넘길지 정한다.
static CAPTURE: Mutex<Option<Capture>> = Mutex::new(None);
/// 상대가 KVM으로 이 기기의 커서를 움직이는 중이면 그 위치.
static POINTER: Mutex<Option<RemotePointer>> = Mutex::new(None);
static OUTBOX: OnceLock<Sender<Outgoing>> = OnceLock::new();
/// 마우스 이동은 이 간격으로 모아 보낸다.
const MOVE_INTERVAL: Duration = Duration::from_millis(8);

enum Outgoing {
    Kvm(Message),
    Session(Message),
}

pub fn init_kvm(app: AppHandle) {
    let (outbox, inbox) = mpsc::channel();
    if OUTBOX.set(outbox).is_err() {
        return;
    }
    thread::spawn(move || deliver(app, inbox));
    #[cfg(not(target_os = "windows"))]
    thread::spawn(poll_cursor);
}

fn deliver(app: AppHandle, inbox: mpsc::Receiver<Outgoing>) {
    let mut moved = (0.0, 0.0);
    let mut last_move = Instant::now();
    loop {
        let next = if moved == (0.0, 0.0) {
            inbox.recv().map_err(|_| RecvTimeoutError::Disconnected)
        } else {
            inbox.recv_timeout(MOVE_INTERVAL.saturating_sub(last_move.elapsed()))
        };
        if let Ok(Outgoing::Kvm(Message::Delta { dx, dy })) = next {
            moved = (moved.0 + dx, moved.1 + dy);
            if last_move.elapsed() < MOVE_INTERVAL {
                continue;
            }
        }
        if moved != (0.0, 0.0) {
            let _ = app.emit("kvm-input", Message::Delta { dx: moved.0, dy: moved.1 });
            moved = (0.0, 0.0);
            last_move = Instant::now();
        }
        match next {
            Ok(Outgoing::Kvm(Message::Delta { .. })) | Err(RecvTimeoutError::Timeout) => {}
            Ok(Outgoing::Kvm(message)) => {
                let _ = app.emit("kvm-input", message);
            }
            Ok(Outgoing::Session(message)) => {
                let _ = app.emit("session-key", message);
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// 입력 하나를 어떻게 할지 정하고 보낸다. 이 PC가 처리하지 말아야 하면 true.
pub fn decide(judge: impl FnOnce(&mut Capture) -> Verdict) -> bool {
    let verdict = judge(CAPTURE.lock().unwrap().get_or_insert_with(Capture::default));
    let outgoing = match verdict {
        Verdict::Local => return false,
        Verdict::Kvm(None) => return true,
        Verdict::Kvm(Some(message)) => Outgoing::Kvm(message),
        Verdict::Session(message) => Outgoing::Session(message),
    };
    if matches!(outgoing, Outgoing::Kvm(Message::Enter { .. })) {
        // 가운데에 두어야 어느 쪽으로든 화면 끝에 막히지 않고 움직인 거리를 잴 수 있다.
        let (x, y) = get_virtual_screen_bounds().center();
        set_os_cursor_pos(x, y);
    }
    if let Some(outbox) = OUTBOX.get() {
        let _ = outbox.send(outgoing);
    }
    true
}

/// Windows가 아닌 곳에서는 커서 위치를 계속 읽어 넘어갔는지 확인한다.
#[cfg(not(target_os = "windows"))]
fn poll_cursor() {
    loop {
        thread::sleep(MOVE_INTERVAL);
        let bounds = get_virtual_screen_bounds();
        let center = bounds.center();
        let Some(at) = get_os_cursor_pos() else { continue };
        let was_controlling = CAPTURE.lock().unwrap().as_ref().is_some_and(Capture::controlling);
        let taken = decide(|capture| capture.moved(at, center, &bounds));
        if taken && was_controlling && at != center {
            set_os_cursor_pos(center.0, center.1);
        }
    }
}

fn change(update: impl FnOnce(&mut Capture)) {
    let (session_keys, kvm) = {
        let mut capture = CAPTURE.lock().unwrap();
        let capture = capture.get_or_insert_with(Capture::default);
        update(capture);
        (capture.session_keys, capture.has_edge())
    };
    #[cfg(target_os = "windows")]
    crate::windows_hooks::listen(session_keys || kvm, kvm);
    #[cfg(not(target_os = "windows"))]
    let _ = (session_keys, kvm);
}

/// `direction` 쪽 화면 끝을 상대 기기와 잇는다. 없으면 KVM을 끈다.
pub fn connect_edge(direction: Option<&str>) {
    change(|capture| capture.set_edge(direction.map(Edge::parse)));
}

/// 원격 제어 창이 Windows 키나 Alt+Tab을 받게 한다.
pub fn capture_session_keys(enabled: bool) {
    change(|capture| capture.set_session_keys(enabled));
}

/// 제어를 이 PC로 되돌린다. `ratio`는 상대 화면에서 나온 위치다.
pub fn release_control(ratio: Option<(f64, f64)>) {
    let bounds = get_virtual_screen_bounds();
    let home = CAPTURE.lock().unwrap().as_mut().and_then(|capture| capture.leave(ratio, &bounds));
    if let Some((x, y)) = home {
        set_os_cursor_pos(x, y);
    }
}

/// 상대의 커서가 이 기기로 들어왔다. 커서를 둘 위치를 돌려준다.
pub fn pointer_enter(direction: &str, ratio: (f64, f64)) -> (f64, f64) {
    let pointer = RemotePointer::enter(Edge::parse(direction), ratio, get_virtual_screen_bounds());
    let position = pointer.position();
    *POINTER.lock().unwrap() = Some(pointer);
    position
}

pub fn pointer_move(dx: f64, dy: f64, dragging: bool) -> Option<Step> {
    let mut pointer = POINTER.lock().unwrap();
    let step = pointer.as_mut()?.moved(dx, dy, dragging);
    if matches!(step, Step::Left(..)) {
        *pointer = None;
    }
    Some(step)
}
