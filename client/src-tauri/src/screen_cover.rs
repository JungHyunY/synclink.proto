//! 원격 제어 중에 이 기기의 모니터를 까맣게 가린다. 원격으로 보내는 화면은 그대로다.

#[cfg(target_os = "macos")]
use crate::mac_cover::Cover;
#[cfg(target_os = "windows")]
use crate::windows_cover::Cover;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// 현장에서 누른 해제 키를 확인하는 간격.
const TICK: Duration = Duration::from_millis(30);
/// 이만큼마다 다시 가린다. 모니터를 꽂거나 깨우면 OS가 원래 화면을 되살린다.
const TICKS_PER_REFRESH: u32 = 10;
/// 모니터 구성이 바뀌는 동안에는 잠깐 실패할 수 있다.
const FAILURES_ALLOWED: u32 = 10;

/// 버리면 화면이 원래대로 돌아와야 한다.
pub trait Screen {
    /// 연결된 모든 모니터를 가린다. 하나라도 못 가리면 false.
    fn cover(&mut self) -> bool;
    /// 현장에서 Ctrl+Alt+Esc를 눌렀는가.
    fn release_pressed(&mut self) -> bool;
}

#[derive(Debug, PartialEq)]
enum Ending {
    Asked,
    Released,
    Lost,
}

fn keep(screen: &mut impl Screen, stop: &Receiver<()>, tick: Duration) -> Ending {
    let mut failures = 0;
    for ticks in 1u32.. {
        if !matches!(stop.recv_timeout(tick), Err(RecvTimeoutError::Timeout)) {
            return Ending::Asked;
        }
        if screen.release_pressed() {
            return Ending::Released;
        }
        if ticks % TICKS_PER_REFRESH == 0 {
            failures = if screen.cover() { 0 } else { failures + 1 };
            if failures > FAILURES_ALLOWED {
                return Ending::Lost;
            }
        }
    }
    Ending::Lost
}

struct Covering {
    stop: Sender<()>,
    thread: JoinHandle<()>,
}

static COVERING: Mutex<Option<Covering>> = Mutex::new(None);

/// 가리거나 되돌리고, 지금 가려져 있는지 돌려준다.
pub fn set(app: &AppHandle, enabled: bool) -> bool {
    let mut covering = COVERING.lock().unwrap();
    if enabled && covering.as_ref().is_some_and(|current| !current.thread.is_finished()) {
        return true;
    }
    if let Some(Covering { stop, thread }) = covering.take() {
        drop(stop);
        let _ = thread.join();
    }
    if enabled {
        *covering = start(app.clone());
    }
    covering.is_some()
}

fn start(app: AppHandle) -> Option<Covering> {
    let (stop, stopped) = mpsc::channel();
    let (started, wait) = mpsc::channel();
    let thread = thread::spawn(move || {
        let mut screen = Cover::new();
        let covered = screen.cover();
        let _ = started.send(covered);
        if !covered {
            return;
        }
        let ending = keep(&mut screen, &stopped, TICK);
        drop(screen);
        match ending {
            Ending::Asked => {}
            Ending::Released => drop(app.emit("screen-cover-ended", "released")),
            Ending::Lost => drop(app.emit("screen-cover-ended", "failed")),
        }
    });
    wait.recv().unwrap_or(false).then_some(Covering { stop, thread })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Fake {
        /// cover()가 차례로 돌려줄 값. 다 쓰면 true.
        answers: Vec<bool>,
        covers: u32,
        released_after: Option<u32>,
    }

    impl Screen for Fake {
        fn cover(&mut self) -> bool {
            self.covers += 1;
            if self.answers.is_empty() { true } else { self.answers.remove(0) }
        }
        fn release_pressed(&mut self) -> bool {
            self.released_after.is_some_and(|covers| self.covers >= covers)
        }
    }

    fn run(screen: &mut Fake) -> Ending {
        let (_stop, stopped) = mpsc::channel();
        keep(screen, &stopped, Duration::ZERO)
    }

    #[test]
    fn stays_covered_until_asked_to_stop() {
        let (stop, stopped) = mpsc::channel();
        drop(stop);
        assert_eq!(keep(&mut Fake::default(), &stopped, TICK), Ending::Asked);
    }

    #[test]
    fn keeps_covering_again_until_released_on_site() {
        let mut screen = Fake { released_after: Some(3), ..Fake::default() };
        assert_eq!(run(&mut screen), Ending::Released);
        assert_eq!(screen.covers, 3);
    }

    #[test]
    fn a_short_failure_while_monitors_change_is_forgiven() {
        let mut answers = vec![false; FAILURES_ALLOWED as usize];
        answers.push(true);
        answers.extend(vec![false; FAILURES_ALLOWED as usize]);
        let covers = answers.len() as u32 + 1;
        assert_eq!(run(&mut Fake { answers, released_after: Some(covers), ..Fake::default() }), Ending::Released);
    }

    #[test]
    fn a_lasting_failure_is_reported() {
        let mut screen = Fake { answers: vec![false; 100], ..Fake::default() };
        assert_eq!(run(&mut screen), Ending::Lost);
    }
}
