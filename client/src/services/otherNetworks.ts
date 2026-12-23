import { invoke } from "@tauri-apps/api/core";

export interface Endpoint {
  address: string;
  port: number;
}

/** 이 기기의 실제 IPv4 주소를 담은 UDP 후보면 그 주소, 아니면 null. */
export function localEndpoint(candidate: string): Endpoint | null {
  const [, , protocol, , address, port, , type] = candidate.split(" ");
  if (protocol?.toLowerCase() !== "udp" || type !== "host" || !/^\d+(\.\d+){3}$/.test(address)) return null;
  return { address, port: Number(port) };
}

/** 같은 후보를 다른 주소로 바꾼다. 원래 주소로 닿으면 그쪽을 먼저 쓰도록 우선순위를 한 단계 낮춘다. */
export function movedTo(candidate: string, { address, port }: Endpoint): string {
  const [foundation, component, protocol, priority, , , ...rest] = candidate.split(" ");
  return [foundation + port, component, protocol, Number(priority) - 256, address, port, ...rest].join(" ");
}

/**
 * 연결 후보를 상대에게 보낸다. macOS의 WebKit은 기본 네트워크 주소만 알려 주므로,
 * VPN 같은 다른 네트워크의 주소도 앱이 받아서 넘겨주도록 하고 함께 보낸다.
 */
export async function sendCandidate(candidate: RTCIceCandidate, send: (candidate: RTCIceCandidateInit) => void) {
  send(candidate);
  const local = localEndpoint(candidate.candidate);
  if (!local) return;
  const { sdpMid, sdpMLineIndex, usernameFragment } = candidate;
  try {
    const others = await invoke<Endpoint[]>("relay_from_other_networks", { address: local.address, port: local.port });
    for (const other of others ?? []) {
      send({ candidate: movedTo(candidate.candidate, other), sdpMid, sdpMLineIndex, usernameFragment });
    }
  } catch (error) {
    console.warn("다른 네트워크의 주소를 쓸 수 없습니다:", error);
  }
}
