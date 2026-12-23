const STUN_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

/** 서버가 이번 세션에 쓰라고 알려 준 ICE 서버. 알려 주지 않는 예전 서버에서는 직접 연결만 시도한다. */
export function iceServersOf(message: { iceServers?: RTCIceServer[] } | string): RTCIceServer[] {
  return (typeof message === "object" && message.iceServers) || STUN_SERVERS;
}
