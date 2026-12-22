//! macOS는 더블클릭을 스스로 판단하지 않고, 이벤트에 적힌 클릭 횟수를 그대로 쓴다.

use std::time::{Duration, Instant};

/// macOS의 기본 더블클릭 간격.
const MAX_INTERVAL: Duration = Duration::from_millis(500);
const MAX_DISTANCE: f64 = 5.0;

pub struct ClickCounter {
    last: Option<(u32, f64, f64, Instant)>,
    count: i64,
}

impl ClickCounter {
    pub const fn new() -> Self {
        Self { last: None, count: 0 }
    }

    /// 버튼을 누를 때마다 부른다. 같은 자리에서 이어진 클릭이면 2, 3...을 돌려준다.
    pub fn press(&mut self, button: u32, x: f64, y: f64, now: Instant) -> i64 {
        let continues = self.last.is_some_and(|(last_button, last_x, last_y, at)| {
            button == last_button
                && now.duration_since(at) <= MAX_INTERVAL
                && (x - last_x).abs() <= MAX_DISTANCE
                && (y - last_y).abs() <= MAX_DISTANCE
        });
        self.count = if continues { self.count + 1 } else { 1 };
        self.last = Some((button, x, y, now));
        self.count
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn presses(clicks: &[(u32, f64, u64)]) -> Vec<i64> {
        let start = Instant::now();
        let mut counter = ClickCounter::new();
        clicks
            .iter()
            .map(|&(button, x, ms)| counter.press(button, x, 100.0, start + Duration::from_millis(ms)))
            .collect()
    }

    #[test]
    fn quick_clicks_in_one_place_count_up() {
        assert_eq!(presses(&[(0, 10.0, 0), (0, 12.0, 200), (0, 11.0, 450)]), [1, 2, 3]);
    }

    #[test]
    fn a_slow_second_click_starts_again() {
        assert_eq!(presses(&[(0, 10.0, 0), (0, 10.0, 501)]), [1, 1]);
    }

    #[test]
    fn a_click_somewhere_else_starts_again() {
        assert_eq!(presses(&[(0, 10.0, 0), (0, 40.0, 100)]), [1, 1]);
    }

    #[test]
    fn another_button_starts_again() {
        assert_eq!(presses(&[(0, 10.0, 0), (1, 10.0, 100), (0, 10.0, 200)]), [1, 1, 1]);
    }
}
