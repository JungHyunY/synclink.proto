//! 화면을 OS의 캡처 기능으로 받아 압축하지 않은 NV12 프레임으로 웹뷰에 넘긴다.
//!
//! 웹뷰가 `frame://` 주소로 다음 프레임을 요청하면 가장 최근 프레임 하나를 준다. 웹뷰가 느리면
//! 중간 프레임은 버려지므로 지연이 쌓이지 않는다.

#[cfg(target_os = "macos")]
mod macos;
mod nv12;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(target_os = "windows")]
use windows as platform;

use screenshots::Screen;
use std::borrow::Cow;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::http::{Response, StatusCode};

pub const SCHEME: &str = "frame";
/// 화면이 그대로면 이만큼 기다린 뒤 빈 응답을 준다.
const WAIT_FOR_FRAME: Duration = Duration::from_secs(1);
/// OS 캡처가 안 될 때 다시 시도하기까지의 시간.
const RETRY_FAST_CAPTURE: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, PartialEq)]
pub struct Settings {
    pub max_width: u32,
    pub fps: u32,
}

/// 웹뷰에 줄 프레임: 너비와 높이(각각 u32 리틀 엔디언) 뒤에 NV12 데이터가 온다.
static NEXT_FRAME: Mutex<Option<Vec<u8>>> = Mutex::new(None);
static FRAME_READY: Condvar = Condvar::new();

const HEADER_LEN: usize = 8;

fn new_frame(width: usize, height: usize) -> Vec<u8> {
    let mut frame = vec![0; HEADER_LEN + nv12::len(width, height)];
    frame[..4].copy_from_slice(&(width as u32).to_le_bytes());
    frame[4..HEADER_LEN].copy_from_slice(&(height as u32).to_le_bytes());
    frame
}

fn publish(frame: Vec<u8>) {
    *NEXT_FRAME.lock().unwrap() = Some(frame);
    FRAME_READY.notify_one();
}

/// `running`이 거짓이 될 때까지 화면을 캡처한다. OS 캡처를 쓸 수 없는 동안은 느린 방식으로 이어 간다.
pub fn run(monitor_index: usize, settings: impl Fn() -> Settings, running: impl Fn() -> bool) {
    *NEXT_FRAME.lock().unwrap() = None;
    while running() {
        let screens = Screen::all().unwrap_or_default();
        let Some(screen) = screens.get(monitor_index).or(screens.first()) else {
            std::thread::sleep(WAIT_FOR_FRAME);
            continue;
        };
        if let Err(error) = platform::run(&screen.display_info, &settings, &running) {
            println!("⚠️ Fast screen capture unavailable, using screenshots: {error}");
            run_screenshots(screen, &settings, &running);
        }
    }
}

fn run_screenshots(screen: &Screen, settings: impl Fn() -> Settings, running: impl Fn() -> bool) {
    let started = Instant::now();
    while running() && started.elapsed() < RETRY_FAST_CAPTURE {
        let frame_started = Instant::now();
        let Settings { max_width, fps } = settings();
        let fps = match publish_screenshot(screen, max_width as usize) {
            Ok((width, height)) => nv12::paced(width, height, fps),
            Err(error) => {
                println!("⚠️ Screenshot failed: {error}");
                std::thread::sleep(WAIT_FOR_FRAME);
                fps
            }
        };
        std::thread::sleep(Duration::from_secs_f64(1.0 / fps as f64).saturating_sub(frame_started.elapsed()));
    }
}

/// 내보낸 그림의 크기를 돌려준다.
fn publish_screenshot(screen: &Screen, max_width: usize) -> Result<(usize, usize), String> {
    let image = screen.capture().map_err(|e| e.to_string())?;
    let (width, height) = (image.width() as usize, image.height() as usize);
    let mut data = image.into_raw();
    data.chunks_exact_mut(4).for_each(|pixel| pixel.swap(0, 2)); // RGBA → BGRA
    Ok(publish_bgra(&nv12::Bgra { data: &data, stride: width * 4, width, height }, max_width))
}

fn publish_bgra(source: &nv12::Bgra, max_width: usize) -> (usize, usize) {
    let (width, height) = nv12::fit(source.width, source.height, max_width);
    let mut frame = new_frame(width, height);
    nv12::convert(source, width, height, &mut frame[HEADER_LEN..]);
    publish(frame);
    (width, height)
}

/// 다음 프레임이 나올 때까지 기다렸다가 응답을 만든다. 전용 스레드에서 부른다.
pub fn next_frame_response() -> Response<Cow<'static, [u8]>> {
    let waiting = NEXT_FRAME.lock().unwrap();
    let (mut frame, _) = FRAME_READY
        .wait_timeout_while(waiting, WAIT_FOR_FRAME, |frame| frame.is_none())
        .unwrap();
    let (status, body) = match frame.take() {
        Some(body) => (StatusCode::OK, body),
        None => (StatusCode::NO_CONTENT, Vec::new()),
    };
    Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .header("Content-Type", "application/octet-stream")
        .header("Cache-Control", "no-store")
        .body(Cow::Owned(body))
        .unwrap()
}
