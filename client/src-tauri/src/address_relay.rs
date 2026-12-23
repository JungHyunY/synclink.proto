//! 다른 네트워크의 주소로 온 P2P 패킷을 웹뷰의 UDP 포트로 넘겨준다.
//! macOS의 WebKit은 기본 네트워크에서만 패킷을 받으므로, 이것이 없으면 VPN으로만 닿는 상대와 연결되지 않는다.
//! 패킷은 암호화된 그대로 오가고, 상대가 맞는지는 WebRTC가 확인한다.

use std::collections::HashMap;
use std::io;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

/// 이 시간 동안 아무것도 오지 않으면 끝난 연결이다. 살아 있는 P2P 연결은 몇 초마다 신호를 주고받는다.
const IDLE: Duration = Duration::from_secs(30);
/// 상대 하나가 주소를 여러 개 쓸 수 있다. 관계없는 기기가 보낸 패킷이 끝없이 쌓이지 않게 막는다.
const MAX_REMOTES: usize = 16;
const MAX_PACKET: usize = 65_536;

/// `address`에서 받은 패킷을 `target`에 넘기고, 답을 보낸 쪽에 돌려준다. 새로 연 주소를 돌려준다.
pub fn start(address: Ipv4Addr, target: SocketAddr) -> io::Result<SocketAddr> {
    start_with_idle(address, target, IDLE)
}

fn start_with_idle(address: Ipv4Addr, target: SocketAddr, idle: Duration) -> io::Result<SocketAddr> {
    let outer = Arc::new(UdpSocket::bind((address, 0))?);
    outer.set_read_timeout(Some(idle))?;
    let opened = outer.local_addr()?;
    thread::spawn(move || {
        let mut remotes: HashMap<SocketAddr, Arc<UdpSocket>> = HashMap::new();
        let mut packet = vec![0; MAX_PACKET];
        while let Ok((length, remote)) = outer.recv_from(&mut packet) {
            if !remotes.contains_key(&remote) {
                if remotes.len() == MAX_REMOTES {
                    continue;
                }
                match return_path(&outer, remote, target, idle) {
                    Ok(inner) => remotes.insert(remote, inner),
                    Err(_) => continue,
                };
            }
            // UDP라서 잃어버린 패킷은 WebRTC가 다시 보낸다.
            let _ = remotes[&remote].send(&packet[..length]);
        }
    });
    Ok(opened)
}

/// 상대마다 다른 포트로 넘겨야 웹뷰가 상대를 구분할 수 있다.
fn return_path(outer: &Arc<UdpSocket>, remote: SocketAddr, target: SocketAddr, idle: Duration) -> io::Result<Arc<UdpSocket>> {
    let inner = Arc::new(UdpSocket::bind((target.ip(), 0))?);
    inner.connect(target)?;
    inner.set_read_timeout(Some(idle))?;
    let (outer, answers) = (outer.clone(), inner.clone());
    thread::spawn(move || {
        let mut packet = vec![0; MAX_PACKET];
        while let Ok(length) = answers.recv(&mut packet) {
            let _ = outer.send_to(&packet[..length], remote);
        }
    });
    Ok(inner)
}

/// 켜져 있는 네트워크의 IPv4 주소. 이 기기 안에서만 쓰는 주소와 자동 할당 주소는 뺀다.
#[cfg(target_os = "macos")]
pub fn own_addresses() -> Vec<Ipv4Addr> {
    let mut addresses = Vec::new();
    unsafe {
        let mut first: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut first) != 0 {
            return addresses;
        }
        let mut next = first;
        while let Some(interface) = next.as_ref() {
            next = interface.ifa_next;
            let running = interface.ifa_flags & libc::IFF_RUNNING as u32 != 0;
            if !running || interface.ifa_addr.is_null() || (*interface.ifa_addr).sa_family != libc::AF_INET as u8 {
                continue;
            }
            let address = Ipv4Addr::from(u32::from_be((*interface.ifa_addr.cast::<libc::sockaddr_in>()).sin_addr.s_addr));
            if !address.is_loopback() && !address.is_link_local() && !addresses.contains(&address) {
                addresses.push(address);
            }
        }
        libc::freeifaddrs(first);
    }
    addresses
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: Ipv4Addr = Ipv4Addr::LOCALHOST;

    fn client() -> UdpSocket {
        let socket = UdpSocket::bind((HOME, 0)).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        socket
    }

    /// 받은 내용 앞에 보낸 쪽 포트를 붙여 돌려준다.
    fn echo() -> SocketAddr {
        let socket = UdpSocket::bind((HOME, 0)).unwrap();
        let address = socket.local_addr().unwrap();
        thread::spawn(move || {
            let mut packet = [0; 2048];
            while let Ok((length, from)) = socket.recv_from(&mut packet) {
                let text = format!("{}:{}", from.port(), String::from_utf8_lossy(&packet[..length]));
                socket.send_to(text.as_bytes(), from).unwrap();
            }
        });
        address
    }

    fn ask(socket: &UdpSocket, relay: SocketAddr, text: &str) -> (String, String) {
        socket.send_to(text.as_bytes(), relay).unwrap();
        let mut packet = [0; 2048];
        let (length, from) = socket.recv_from(&mut packet).unwrap();
        assert_eq!(from, relay);
        let answer = String::from_utf8_lossy(&packet[..length]).into_owned();
        let (port, body) = answer.split_once(':').unwrap();
        (port.to_string(), body.to_string())
    }

    #[test]
    fn each_remote_gets_its_own_answers_through_its_own_port() {
        let relay = start(HOME, echo()).unwrap();
        let (one, two) = (client(), client());
        let (first_port, first) = ask(&one, relay, "one");
        let (second_port, second) = ask(&two, relay, "two");
        assert_eq!((first.as_str(), second.as_str()), ("one", "two"));
        assert_ne!(first_port, second_port);
        assert_eq!(ask(&one, relay, "again"), (first_port, "again".to_string()));
    }

    #[test]
    fn closes_when_nothing_arrives() {
        let relay = start_with_idle(HOME, echo(), Duration::from_millis(100)).unwrap();
        let remote = client();
        ask(&remote, relay, "hello");
        thread::sleep(Duration::from_millis(600));
        UdpSocket::bind(relay).expect("the port is free again");
    }

    #[test]
    fn ignores_more_remotes_than_a_peer_needs() {
        let relay = start(HOME, echo()).unwrap();
        let remotes: Vec<_> = (0..MAX_REMOTES).map(|_| client()).collect();
        for remote in &remotes {
            ask(remote, relay, "hello");
        }
        let extra = client();
        extra.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
        extra.send_to(b"hello", relay).unwrap();
        assert!(extra.recv_from(&mut [0; 16]).is_err());
        ask(&remotes[0], relay, "still served");
    }
}
