//! Windows 키보드로 Mac을 다룰 때의 키 변환. Ctrl은 Command, Windows 키는 Control, Alt+Tab은 Command+Tab이 된다.

use rdev::Key;

#[derive(Default)]
pub struct MacShortcuts {
    alt: Option<Key>,
    /// Alt+Tab으로 앱을 고르는 중이라 Alt 대신 Command를 누르고 있다.
    switching_apps: bool,
}

impl MacShortcuts {
    pub const fn new() -> Self {
        Self { alt: None, switching_apps: false }
    }

    /// 차례로 누르거나(true) 뗄(false) 키.
    pub fn translate(&mut self, key: Key, pressed: bool) -> Vec<(Key, bool)> {
        match key {
            Key::ControlLeft | Key::ControlRight => vec![(Key::MetaLeft, pressed)],
            Key::MetaLeft | Key::MetaRight => vec![(Key::ControlLeft, pressed)],
            Key::Alt | Key::AltGr => {
                self.alt = pressed.then_some(key);
                if !pressed && std::mem::take(&mut self.switching_apps) {
                    return vec![(Key::MetaLeft, false)];
                }
                if self.switching_apps {
                    return vec![]; // 누르고 있는 Alt의 반복 입력
                }
                vec![(key, pressed)]
            }
            Key::Tab if pressed && !self.switching_apps => match self.alt {
                Some(alt) => {
                    self.switching_apps = true;
                    vec![(alt, false), (Key::MetaLeft, true), (Key::Tab, true)]
                }
                None => vec![(Key::Tab, true)],
            },
            _ => vec![(key, pressed)],
        }
    }
}

/// rdev가 macOS에서 모르는 키는 macOS 키 번호로 보낸다.
#[cfg(target_os = "macos")]
pub fn native(key: Key) -> Key {
    match key {
        Key::Insert => Key::Unknown(114),
        Key::Home => Key::Unknown(115),
        Key::PageUp => Key::Unknown(116),
        Key::Delete => Key::Unknown(117),
        Key::End => Key::Unknown(119),
        Key::PageDown => Key::Unknown(121),
        Key::KpMultiply => Key::Unknown(67),
        _ => key,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play(keys: &[(Key, bool)]) -> Vec<(Key, bool)> {
        let mut shortcuts = MacShortcuts::new();
        keys.iter().flat_map(|(key, pressed)| shortcuts.translate(*key, *pressed)).collect()
    }

    #[test]
    fn ctrl_c_becomes_command_c() {
        let keys = [(Key::ControlLeft, true), (Key::KeyC, true), (Key::KeyC, false), (Key::ControlLeft, false)];
        assert_eq!(play(&keys), [(Key::MetaLeft, true), (Key::KeyC, true), (Key::KeyC, false), (Key::MetaLeft, false)]);
    }

    #[test]
    fn windows_key_becomes_control() {
        assert_eq!(play(&[(Key::MetaLeft, true), (Key::MetaLeft, false)]), [(Key::ControlLeft, true), (Key::ControlLeft, false)]);
    }

    #[test]
    fn alt_tab_switches_apps_until_alt_is_released() {
        let tab = [(Key::Tab, true), (Key::Tab, false)];
        let keys = [&[(Key::Alt, true)][..], &tab, &[(Key::Alt, true)], &tab, &[(Key::Alt, false)]].concat();
        let expected = [&[(Key::Alt, true), (Key::Alt, false), (Key::MetaLeft, true)][..], &tab, &tab, &[(Key::MetaLeft, false)]].concat();
        assert_eq!(play(&keys), expected);
    }

    #[test]
    fn alt_and_tab_alone_stay_the_same() {
        let keys = [(Key::Alt, true), (Key::KeyF, true), (Key::KeyF, false), (Key::Alt, false), (Key::Tab, true), (Key::Tab, false)];
        assert_eq!(play(&keys), keys);
    }
}
