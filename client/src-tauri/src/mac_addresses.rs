//! macOS의 WebKit은 카메라나 마이크를 쓰지 않는 페이지의 P2P 연결에서 이 기기의 주소를 가린다.
//! 그러면 이름 조회(mDNS)를 막은 네트워크에서 연결되지 않고, 다른 네트워크의 주소를 이어 줄 수도 없다(address_relay).

use objc2::rc::Retained;
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_web_kit::WKWebViewConfiguration;

/// P2P 연결이 실제 주소를 쓰는 웹뷰 설정. 주소는 PIN을 통과한 상대에게만 전달된다.
/// WebKit이 웹뷰를 만들 때만 읽으므로, 만든 뒤에 바꾸면 효과가 없다. 메인 스레드에서 불러야 한다.
pub fn unmasked() -> Retained<WKWebViewConfiguration> {
    let main_thread = MainThreadMarker::new().expect("webviews are configured on the main thread");
    unsafe {
        let configuration = WKWebViewConfiguration::new(main_thread);
        let preferences = configuration.preferences();
        // 공개되지 않은 설정이라 macOS 버전에 따라 없을 수 있다.
        let supported: bool = msg_send![&*preferences, respondsToSelector: sel!(_setICECandidateFilteringEnabled:)];
        if supported {
            let _: () = msg_send![&*preferences, _setICECandidateFilteringEnabled: false];
        } else {
            println!("⚠️ WebKit on this macOS version always masks the addresses of this device");
        }
        configuration
    }
}
