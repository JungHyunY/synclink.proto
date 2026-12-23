//! 이 PC의 키보드와 마우스 입력을 상대 기기로 넘길지 판단한다. OS 호출은 하지 않는다.
#![cfg_attr(not(target_os = "windows"), allow(dead_code))] // 키와 버튼은 Windows에서만 넘긴다

use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl Bounds {
    /// 화면 안의 위치를 0~1 비율로 바꾼다.
    fn ratio(&self, x: f64, y: f64) -> (f64, f64) {
        let part = |value: f64, min: f64, max: f64| ((value - min) / (max - min).max(1.0)).clamp(0.0, 1.0);
        (part(x, self.min_x, self.max_x), part(y, self.min_y, self.max_y))
    }

    fn at(&self, (x, y): (f64, f64)) -> (f64, f64) {
        self.clamp(self.min_x + x * (self.max_x - self.min_x), self.min_y + y * (self.max_y - self.min_y))
    }

    fn clamp(&self, x: f64, y: f64) -> (f64, f64) {
        (x.clamp(self.min_x, self.max_x - 1.0), y.clamp(self.min_y, self.max_y - 1.0))
    }

    pub fn center(&self) -> (f64, f64) {
        (((self.min_x + self.max_x) / 2.0).floor(), ((self.min_y + self.max_y) / 2.0).floor())
    }

    /// `edge` 쪽 끝에 닿았는가.
    fn touches(&self, edge: Edge, x: f64, y: f64) -> bool {
        match edge {
            Edge::Right => x >= self.max_x - 1.0,
            Edge::Left => x <= self.min_x,
            Edge::Top => y <= self.min_y,
            Edge::Bottom => y >= self.max_y - 1.0,
        }
    }

    /// `edge` 쪽 끝에서 조금 안쪽. 끝에 붙여 두면 바로 다시 넘어간다.
    fn just_inside(&self, edge: Edge, ratio: (f64, f64)) -> (f64, f64) {
        const INSET: f64 = 10.0;
        let (x, y) = self.at(ratio);
        match edge {
            Edge::Right => (self.max_x - INSET, y),
            Edge::Left => (self.min_x + INSET, y),
            Edge::Top => (x, self.min_y + INSET),
            Edge::Bottom => (x, self.max_y - INSET),
        }
    }
}

/// 상대 화면이 놓인 쪽.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Right,
    Left,
    Top,
    Bottom,
}

impl Edge {
    pub fn parse(name: &str) -> Self {
        match name {
            "left" => Edge::Left,
            "top" => Edge::Top,
            "bottom" => Edge::Bottom,
            _ => Edge::Right,
        }
    }

    fn opposite(self) -> Self {
        match self {
            Edge::Right => Edge::Left,
            Edge::Left => Edge::Right,
            Edge::Top => Edge::Bottom,
            Edge::Bottom => Edge::Top,
        }
    }
}

/// 상대 기기로 보내는 KVM 메시지.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Message {
    Enter { direction: Edge, norm_x: f64, norm_y: f64 },
    Delta { dx: f64, dy: f64 },
    Button { button: &'static str, state: &'static str },
    Wheel { delta_y: f64 },
    Key { key: &'static str, code: &'static str, state: &'static str },
    Exit,
}

fn key_message(name: &'static str, pressed: bool) -> Message {
    Message::Key { key: name, code: name, state: state_name(pressed) }
}

fn state_name(pressed: bool) -> &'static str {
    if pressed { "down" } else { "up" }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Verdict {
    /// 이 PC가 평소처럼 처리한다.
    Local,
    /// 이 PC에는 전달하지 않는다. 메시지가 있으면 KVM 상대에게 보낸다.
    Kvm(Option<Message>),
    /// 이 PC에는 전달하지 않고 원격 제어 창에 보낸다.
    Session(Message),
}

#[derive(Clone, Copy, PartialEq)]
enum Taker {
    Kvm,
    Session,
    /// 넘어가 있을 때 누른 키를 돌아온 뒤에 떼었다. 상대는 이미 뗀 상태다.
    Nobody,
}

#[derive(Default)]
pub struct Capture {
    edge: Option<Edge>,
    controlling: bool,
    /// 원격 제어 창이 Windows 단축키를 받는 중인가.
    pub session_keys: bool,
    taken_keys: HashMap<u32, Taker>,
    taken_buttons: HashSet<&'static str>,
    local_buttons: HashSet<&'static str>,
}

mod vk {
    pub const TAB: u32 = 0x09;
    pub const ESCAPE: u32 = 0x1B;
    pub const SPACE: u32 = 0x20;
    pub const LEFT_WIN: u32 = 0x5B;
    pub const RIGHT_WIN: u32 = 0x5C;
    pub const F4: u32 = 0x73;
    pub const CONTROLS: [u32; 2] = [0xA2, 0xA3];
    pub const ALTS: [u32; 2] = [0xA4, 0xA5];
}

impl Capture {
    pub fn set_edge(&mut self, edge: Option<Edge>) {
        self.edge = edge;
        self.local_buttons.clear();
        self.come_home();
    }

    pub fn has_edge(&self) -> bool {
        self.edge.is_some()
    }

    pub fn set_session_keys(&mut self, enabled: bool) {
        self.session_keys = enabled;
        // 창을 벗어난 사이에 뗀 키를 눌린 것으로 착각하지 않게 한다.
        self.taken_keys.retain(|_, taker| *taker != Taker::Session);
    }

    pub fn controlling(&self) -> bool {
        self.controlling
    }

    /// 제어를 이 PC로 돌린다. `ratio`가 있으면 넘어갔던 쪽 끝의 그 높이로 커서를 옮긴다.
    pub fn leave(&mut self, ratio: Option<(f64, f64)>, bounds: &Bounds) -> Option<(f64, f64)> {
        let was_controlling = self.controlling;
        self.come_home();
        ratio.filter(|_| was_controlling).zip(self.edge).map(|(ratio, edge)| bounds.just_inside(edge, ratio))
    }

    fn come_home(&mut self) {
        self.controlling = false;
        self.taken_keys.values_mut().filter(|taker| **taker == Taker::Kvm).for_each(|taker| *taker = Taker::Nobody);
    }

    /// `held_here`는 이 PC가 눌린 것으로 아는 키인지 알려 준다.
    pub fn key(&mut self, code: u32, extended: bool, pressed: bool, held_here: impl Fn(u32) -> bool) -> Verdict {
        let name = key_name(code, extended);
        if !pressed {
            return match self.taken_keys.remove(&code) {
                None => Verdict::Local,
                Some(Taker::Nobody) => Verdict::Kvm(None),
                Some(Taker::Kvm) => Verdict::Kvm(name.map(|name| key_message(name, false))),
                Some(Taker::Session) => name.map_or(Verdict::Kvm(None), |name| Verdict::Session(key_message(name, false))),
            };
        }
        let held = |code: &u32| self.taken_keys.contains_key(code) || held_here(*code);
        let (control, alt) = (vk::CONTROLS.iter().any(held), vk::ALTS.iter().any(held));

        if self.controlling {
            if !self.taken_keys.contains_key(&code) && held_here(code) {
                return Verdict::Local; // 넘어가기 전부터 누르고 있던 키
            }
            if code == vk::ESCAPE && control && alt {
                self.come_home();
                self.taken_keys.insert(code, Taker::Nobody);
                return Verdict::Kvm(Some(Message::Exit));
            }
            self.taken_keys.insert(code, Taker::Kvm);
            return Verdict::Kvm(name.map(|name| key_message(name, true)));
        }

        let is_win = |code: u32| code == vk::LEFT_WIN || code == vk::RIGHT_WIN;
        let win = self.taken_keys.iter().any(|(code, taker)| is_win(*code) && *taker == Taker::Session);
        let windows_shortcut = is_win(code)
            || win
            || alt && [vk::TAB, vk::ESCAPE, vk::SPACE, vk::F4].contains(&code)
            || control && code == vk::ESCAPE;
        match name {
            Some(name) if self.session_keys && windows_shortcut => {
                self.taken_keys.insert(code, Taker::Session);
                Verdict::Session(key_message(name, true))
            }
            _ => Verdict::Local,
        }
    }

    /// 마우스가 `cursor`에서 `to`로 움직이려 한다.
    pub fn moved(&mut self, to: (f64, f64), cursor: (f64, f64), bounds: &Bounds) -> Verdict {
        if self.controlling {
            let (dx, dy) = (to.0 - cursor.0, to.1 - cursor.1);
            // 넘어가며 커서를 가운데로 옮길 때, 그 전에 생긴 이동이 한 번 크게 튈 수 있다.
            let jumped = dx.abs() > (bounds.max_x - bounds.min_x) / 3.0 || dy.abs() > (bounds.max_y - bounds.min_y) / 3.0;
            return Verdict::Kvm((!jumped && (dx, dy) != (0.0, 0.0)).then_some(Message::Delta { dx, dy }));
        }
        match self.edge {
            Some(edge) if self.local_buttons.is_empty() && bounds.touches(edge, to.0, to.1) => {
                self.controlling = true;
                let (norm_x, norm_y) = bounds.ratio(to.0, to.1);
                Verdict::Kvm(Some(Message::Enter { direction: edge, norm_x, norm_y }))
            }
            _ => Verdict::Local,
        }
    }

    pub fn button(&mut self, button: &'static str, pressed: bool) -> Verdict {
        if pressed && self.controlling {
            self.taken_buttons.insert(button);
        } else if pressed {
            self.local_buttons.insert(button);
            return Verdict::Local;
        } else if !self.taken_buttons.remove(button) {
            self.local_buttons.remove(button);
            return Verdict::Local;
        }
        Verdict::Kvm(self.controlling.then_some(Message::Button { button, state: state_name(pressed) }))
    }

    /// `notches`는 위로 굴릴 때 양수, 한 칸에 1이다. 상대는 브라우저 기준(아래로 100)으로 받는다.
    pub fn wheel(&mut self, notches: f64) -> Verdict {
        if !self.controlling {
            return Verdict::Local;
        }
        Verdict::Kvm(Some(Message::Wheel { delta_y: notches * -100.0 }))
    }
}

/// 상대 기기의 KVM 입력을 받아 이 기기의 커서를 움직인다.
pub struct RemotePointer {
    position: (f64, f64),
    bounds: Bounds,
    entered_at: Edge,
}

#[derive(Debug, PartialEq)]
pub enum Step {
    At(f64, f64),
    /// 들어온 쪽 끝을 넘어 돌아갔다. 화면 안의 비율 좌표다.
    Left(f64, f64),
}

impl RemotePointer {
    /// `direction`은 상대가 커서를 민 쪽이다. 오른쪽으로 밀면 이 화면의 왼쪽 끝으로 들어온다.
    pub fn enter(direction: Edge, ratio: (f64, f64), bounds: Bounds) -> Self {
        let entered_at = direction.opposite();
        Self { position: bounds.just_inside(entered_at, ratio), bounds, entered_at }
    }

    pub fn position(&self) -> (f64, f64) {
        self.position
    }

    pub fn moved(&mut self, dx: f64, dy: f64, dragging: bool) -> Step {
        let (x, y) = (self.position.0 + dx, self.position.1 + dy);
        let past = match self.entered_at {
            Edge::Left => x < self.bounds.min_x,
            Edge::Right => x >= self.bounds.max_x,
            Edge::Top => y < self.bounds.min_y,
            Edge::Bottom => y >= self.bounds.max_y,
        };
        if past && !dragging {
            let (x, y) = self.bounds.ratio(x, y);
            return Step::Left(x, y);
        }
        self.position = self.bounds.clamp(x, y);
        Step::At(self.position.0, self.position.1)
    }
}

/// Windows 가상 키 코드를 브라우저의 `KeyboardEvent.code` 이름으로 바꾼다.
fn key_name(code: u32, extended: bool) -> Option<&'static str> {
    const DIGITS: [&str; 10] =
        ["Digit0", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"];
    const LETTERS: [&str; 26] = [
        "KeyA", "KeyB", "KeyC", "KeyD", "KeyE", "KeyF", "KeyG", "KeyH", "KeyI", "KeyJ", "KeyK", "KeyL", "KeyM", "KeyN",
        "KeyO", "KeyP", "KeyQ", "KeyR", "KeyS", "KeyT", "KeyU", "KeyV", "KeyW", "KeyX", "KeyY", "KeyZ",
    ];
    const NUMPAD: [&str; 10] = [
        "Numpad0", "Numpad1", "Numpad2", "Numpad3", "Numpad4", "Numpad5", "Numpad6", "Numpad7", "Numpad8", "Numpad9",
    ];
    const FUNCTIONS: [&str; 12] = ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"];
    Some(match code {
        0x30..=0x39 => DIGITS[(code - 0x30) as usize],
        0x41..=0x5A => LETTERS[(code - 0x41) as usize],
        0x60..=0x69 => NUMPAD[(code - 0x60) as usize],
        0x70..=0x7B => FUNCTIONS[(code - 0x70) as usize],
        0x08 => "Backspace",
        0x09 => "Tab",
        0x0D if extended => "NumpadEnter",
        0x0D => "Enter",
        0x13 => "Pause",
        0x14 => "CapsLock",
        0x15 | 0xA5 => "HangulMode", // 한글 자판의 한/영 키는 오른쪽 Alt 자리다
        0x19 => "HanjaMode",
        0x1B => "Escape",
        0x20 => "Space",
        0x21 => "PageUp",
        0x22 => "PageDown",
        0x23 => "End",
        0x24 => "Home",
        0x25 => "ArrowLeft",
        0x26 => "ArrowUp",
        0x27 => "ArrowRight",
        0x28 => "ArrowDown",
        0x2C => "PrintScreen",
        0x2D => "Insert",
        0x2E => "Delete",
        0x5B => "MetaLeft",
        0x5C => "MetaRight",
        0x6A => "NumpadMultiply",
        0x6B => "NumpadAdd",
        0x6D => "NumpadSubtract",
        0x6E => "NumpadDecimal",
        0x6F => "NumpadDivide",
        0x90 => "NumLock",
        0x91 => "ScrollLock",
        0xA0 => "ShiftLeft",
        0xA1 => "ShiftRight",
        0xA2 => "ControlLeft",
        0xA3 => "ControlRight",
        0xA4 => "AltLeft",
        0xBA => "Semicolon",
        0xBB => "Equal",
        0xBC => "Comma",
        0xBD => "Minus",
        0xBE => "Period",
        0xBF => "Slash",
        0xC0 => "Backquote",
        0xDB => "BracketLeft",
        0xDC => "Backslash",
        0xDD => "BracketRight",
        0xDE => "Quote",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Bounds = Bounds { min_x: 0.0, min_y: 0.0, max_x: 1920.0, max_y: 1080.0 };
    const CENTER: (f64, f64) = (960.0, 540.0);
    const SHIFT: u32 = 0xA0;
    const CTRL: u32 = 0xA2;
    const ALT: u32 = 0xA4;
    const KEY_D: u32 = 0x44;

    fn nothing_held(_: u32) -> bool {
        false
    }

    fn kvm(name: &'static str, pressed: bool) -> Verdict {
        Verdict::Kvm(Some(key_message(name, pressed)))
    }

    fn session(name: &'static str, pressed: bool) -> Verdict {
        Verdict::Session(key_message(name, pressed))
    }

    fn crossed(edge: Edge, to: (f64, f64)) -> Capture {
        let mut capture = Capture::default();
        capture.set_edge(Some(edge));
        assert!(matches!(capture.moved(to, CENTER, &SCREEN), Verdict::Kvm(Some(Message::Enter { .. }))));
        capture
    }

    #[test]
    fn crosses_only_at_the_chosen_edge() {
        let mut capture = Capture::default();
        assert_eq!(capture.moved((1919.0, 5.0), CENTER, &SCREEN), Verdict::Local);
        capture.set_edge(Some(Edge::Right));
        for to in [(1900.0, 540.0), (0.0, 540.0), (900.0, 0.0), (900.0, 1079.0)] {
            assert_eq!(capture.moved(to, CENTER, &SCREEN), Verdict::Local);
        }
        let entered = Message::Enter { direction: Edge::Right, norm_x: 1.0, norm_y: 0.5 };
        assert_eq!(capture.moved((1925.0, 540.0), CENTER, &SCREEN), Verdict::Kvm(Some(entered)));
    }

    #[test]
    fn moves_the_same_distance_in_every_direction() {
        let mut capture = crossed(Edge::Right, (1919.0, 540.0));
        for (dx, dy) in [(30.0, 0.0), (-30.0, 0.0), (0.0, 30.0), (0.0, -30.0)] {
            let to = (CENTER.0 + dx, CENTER.1 + dy);
            assert_eq!(capture.moved(to, CENTER, &SCREEN), Verdict::Kvm(Some(Message::Delta { dx, dy })));
        }
    }

    #[test]
    fn a_move_from_before_the_crossing_does_not_jump() {
        let mut capture = crossed(Edge::Right, (1919.0, 540.0));
        assert_eq!(capture.moved((1919.0, 541.0), CENTER, &SCREEN), Verdict::Kvm(None));
    }

    #[test]
    fn dragging_to_the_edge_stays_on_this_pc() {
        let mut capture = Capture::default();
        capture.set_edge(Some(Edge::Right));
        assert_eq!(capture.button("left", true), Verdict::Local);
        assert_eq!(capture.moved((1919.0, 5.0), CENTER, &SCREEN), Verdict::Local);
        assert_eq!(capture.button("left", false), Verdict::Local);
        assert_ne!(capture.moved((1919.0, 5.0), CENTER, &SCREEN), Verdict::Local);
    }

    #[test]
    fn input_goes_only_to_the_other_side_while_controlling() {
        let mut capture = crossed(Edge::Right, (1919.0, 540.0));
        assert_eq!(capture.key(KEY_D, false, true, nothing_held), kvm("KeyD", true));
        assert_eq!(capture.key(KEY_D, false, false, nothing_held), kvm("KeyD", false));
        assert_eq!(capture.button("right", true), Verdict::Kvm(Some(Message::Button { button: "right", state: "down" })));
        assert_eq!(capture.wheel(1.0), Verdict::Kvm(Some(Message::Wheel { delta_y: -100.0 })));
    }

    #[test]
    fn escape_reaches_the_other_side_and_ctrl_alt_escape_comes_home() {
        let mut capture = crossed(Edge::Right, (1919.0, 540.0));
        assert_eq!(capture.key(vk::ESCAPE, false, true, nothing_held), kvm("Escape", true));
        capture.key(vk::ESCAPE, false, false, nothing_held);
        capture.key(CTRL, false, true, nothing_held);
        capture.key(ALT, false, true, nothing_held);
        assert_eq!(capture.key(vk::ESCAPE, false, true, nothing_held), Verdict::Kvm(Some(Message::Exit)));
        assert!(!capture.controlling());
        // 떼는 신호는 이 PC에도 상대에게도 가지 않는다.
        for code in [vk::ESCAPE, CTRL, ALT] {
            assert_eq!(capture.key(code, false, false, nothing_held), Verdict::Kvm(None));
        }
        assert_eq!(capture.key(KEY_D, false, true, nothing_held), Verdict::Local);
    }

    #[test]
    fn a_key_held_before_crossing_is_released_on_this_pc() {
        let mut capture = crossed(Edge::Right, (1919.0, 540.0));
        assert_eq!(capture.key(SHIFT, false, true, |code| code == SHIFT), Verdict::Local);
        assert_eq!(capture.key(SHIFT, false, false, |code| code == SHIFT), Verdict::Local);
    }

    #[test]
    fn a_button_released_after_coming_home_is_not_seen_here() {
        let mut capture = crossed(Edge::Right, (1919.0, 540.0));
        capture.button("left", true);
        capture.leave(None, &SCREEN);
        assert_eq!(capture.button("left", false), Verdict::Kvm(None));
        assert_eq!(capture.button("left", true), Verdict::Local);
    }

    #[test]
    fn coming_home_does_not_cross_again() {
        for (edge, at) in [
            (Edge::Right, (1919.0, 270.0)),
            (Edge::Left, (0.0, 270.0)),
            (Edge::Top, (480.0, 0.0)),
            (Edge::Bottom, (480.0, 1079.0)),
        ] {
            let mut capture = crossed(edge, at);
            let home = capture.leave(Some((0.25, 0.25)), &SCREEN).unwrap();
            assert_eq!(capture.moved(home, home, &SCREEN), Verdict::Local);
            assert_eq!(capture.leave(Some((0.25, 0.25)), &SCREEN), None);
        }
    }

    #[test]
    fn windows_shortcuts_go_to_the_remote_session() {
        let mut capture = Capture::default();
        assert_eq!(capture.key(vk::LEFT_WIN, true, true, nothing_held), Verdict::Local);
        capture.session_keys = true;
        assert_eq!(capture.key(vk::LEFT_WIN, true, true, nothing_held), session("MetaLeft", true));
        assert_eq!(capture.key(KEY_D, false, true, nothing_held), session("KeyD", true));
        assert_eq!(capture.key(KEY_D, false, false, nothing_held), session("KeyD", false));
        assert_eq!(capture.key(vk::LEFT_WIN, true, false, nothing_held), session("MetaLeft", false));
        assert_eq!(capture.key(vk::TAB, false, true, |code| code == ALT), session("Tab", true));
        assert_eq!(capture.key(vk::F4, false, true, |code| code == ALT), session("F4", true));
        assert_eq!(capture.key(vk::ESCAPE, false, true, |code| code == CTRL), session("Escape", true));
    }

    #[test]
    fn other_keys_reach_the_session_window_as_before() {
        let mut capture = Capture { session_keys: true, ..Default::default() };
        for code in [KEY_D, vk::TAB, vk::ESCAPE, CTRL, ALT, SHIFT] {
            assert_eq!(capture.key(code, false, true, nothing_held), Verdict::Local);
        }
        assert_eq!(capture.key(0x43, false, true, |code| code == CTRL), Verdict::Local);
    }

    #[test]
    fn the_other_side_knows_every_key_name() {
        let names: Vec<_> = (0..=255).flat_map(|code| [key_name(code, false), key_name(code, true)]).flatten().collect();
        assert!(names.len() > 180);
        for name in names {
            assert!(crate::str_to_key(name).is_some(), "{name}");
        }
    }

    #[test]
    fn the_message_format_matches_the_app() {
        let json = |message| serde_json::to_value(message).unwrap();
        assert_eq!(
            json(Message::Enter { direction: Edge::Top, norm_x: 0.5, norm_y: 0.0 }),
            serde_json::json!({ "type": "enter", "direction": "top", "normX": 0.5, "normY": 0.0 })
        );
        assert_eq!(json(Message::Wheel { delta_y: 100.0 }), serde_json::json!({ "type": "wheel", "deltaY": 100.0 }));
        assert_eq!(json(Message::Exit), serde_json::json!({ "type": "exit" }));
    }

    #[test]
    fn the_pointer_enters_at_the_facing_edge_and_leaves_only_there() {
        let mac = Bounds { min_x: 0.0, min_y: 0.0, max_x: 1512.0, max_y: 982.0 };
        let mut pointer = RemotePointer::enter(Edge::Right, (1.0, 0.5), mac);
        assert_eq!(pointer.position(), (10.0, 491.0));
        assert_eq!(pointer.moved(5000.0, -5000.0, false), Step::At(1511.0, 0.0));
        assert_eq!(pointer.moved(-1500.0, 491.0, false), Step::At(11.0, 491.0));
        assert_eq!(pointer.moved(-12.0, 0.0, true), Step::At(0.0, 491.0)); // 끌고 있을 때는 머문다
        assert_eq!(pointer.moved(-1.0, 0.0, false), Step::Left(0.0, 0.5));
    }

    #[test]
    fn a_screen_left_of_the_main_one_is_reachable() {
        let two = Bounds { min_x: -1920.0, min_y: 0.0, max_x: 1920.0, max_y: 1080.0 };
        let mut pointer = RemotePointer::enter(Edge::Left, (0.0, 0.5), two);
        assert_eq!(pointer.moved(-3000.0, 0.0, false), Step::At(-1090.0, 540.0));
        assert_eq!(pointer.moved(3010.0, 0.0, false), Step::Left(1.0, 0.5));
    }
}
