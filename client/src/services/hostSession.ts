import { ControlTurns } from "./controlTurns";
import { sendCandidate } from "./otherNetworks";
import { CoverState } from "./screenCover";
import { preferH264 } from "./sdp";
import { captureWidth } from "./viewWidth";

/** 연결이 끊긴 게스트를 기다리는 시간. */
const GUEST_RETURN_MS = 10_000;
/** 글자가 읽히려면 해상도를 지켜야 한다. 회선이 느리면 장면 수가 준다. */
const MAX_VIDEO_BITRATE = 12_000_000;

export type SessionMode = "screen" | "flow";

export interface HostSessionHandlers {
  signal(event: "offer" | "ice-candidate", payload: Record<string, unknown>): void;
  screen(): MediaStream | null;
  /** 제어하는 게스트가 보낸 내용만 온다. */
  onControl(payload: any): void;
  onFlow(payload: any): void;
  /** 제어하는 게스트나 그 채널이 바뀌었다. */
  onController(controller: Guest | null): void;
  onGuests(count: number): void;
  /** 게스트들의 창에 맞춰 화면을 이 너비로 캡처한다. */
  onViewWidth(width: number): void;
  onConnected(): void;
  onEmpty(): void;
}

export interface Guest {
  id: string;
  mode: SessionMode;
  control: RTCDataChannel | null;
  flow: RTCDataChannel | null;
}

interface ConnectedGuest extends Guest {
  peer: RTCPeerConnection;
  candidates: RTCIceCandidateInit[];
  /** 게스트의 창에 그려지는 화면 너비. 예전 버전의 게스트는 알려 주지 않는다. */
  viewWidth?: number;
  lostTimer?: ReturnType<typeof setTimeout>;
}

/** 이 PC에 접속한 게스트들. 화면은 모두에게 보내고 입력은 한 명에게서만 받는다. */
export class HostSession {
  private guests = new Map<string, ConnectedGuest>();
  private turns = new ControlTurns();
  private newest = "";
  private covered = false;

  constructor(private handlers: () => HostSessionHandlers) {}

  async join(id: string, mode: SessionMode, iceServers: RTCIceServer[]) {
    this.disconnect(id);
    const peer = new RTCPeerConnection({ iceServers });
    const guest: ConnectedGuest = { id, mode, peer, control: null, flow: null, candidates: [] };
    this.guests.set(id, guest);
    this.newest = id;
    this.turns.join(id);

    this.listenFlow(guest, peer.createDataChannel("synclink-flow", { ordered: true }));
    this.listenControl(guest, peer.createDataChannel("synclink-control", { ordered: true }));
    peer.ondatachannel = ({ channel }) => {
      if (channel.label === "synclink-flow") this.listenFlow(guest, channel);
      else if (channel.label === "synclink-control") this.listenControl(guest, channel);
    };
    peer.onicecandidate = ({ candidate }) => {
      if (candidate) sendCandidate(candidate, (candidate) => this.handlers().signal("ice-candidate", { target: id, candidate }));
    };
    peer.onconnectionstatechange = () => this.onConnectionState(guest);

    const screen = mode === "flow" ? null : this.handlers().screen();
    screen?.getTracks().forEach((track) => peer.addTrack(track, screen));
    this.announce();
    this.handlers().onGuests(this.guests.size);
    this.updateViewWidth();

    await keepSharp(peer);
    const offer = await peer.createOffer();
    const sdp = { type: offer.type, sdp: preferH264(offer.sdp || "") };
    await peer.setLocalDescription(sdp);
    this.handlers().signal("offer", { target: id, sdp, mode });
  }

  /** 예전 서버는 누가 보냈는지 알려 주지 않으므로, 그때는 가장 최근 게스트로 본다. */
  async answer(from: string | undefined, sdp: RTCSessionDescriptionInit) {
    const guest = this.guests.get(from ?? this.newest);
    if (!guest) return;
    await guest.peer.setRemoteDescription({ type: sdp.type, sdp: preferH264(sdp.sdp || "") });
    for (const candidate of guest.candidates.splice(0)) await guest.peer.addIceCandidate(candidate);
    this.handlers().onConnected();
  }

  async candidate(from: string | undefined, candidate: RTCIceCandidateInit) {
    const guest = this.guests.get(from ?? this.newest);
    if (guest?.peer.remoteDescription) await guest.peer.addIceCandidate(candidate);
    else guest?.candidates.push(candidate);
  }

  /** 게스트가 P2P나 서버를 거쳐 보낸 제어 내용. */
  receive(from: string | undefined, payload: any) {
    const id = from ?? this.newest;
    if (payload.type === "view-size") {
      const guest = this.guests.get(id);
      if (!guest || !(payload.width > 0)) return;
      guest.viewWidth = payload.width;
      this.updateViewWidth(); // 보기만 하는 게스트의 창에도 맞춘다
    } else if (payload.type === "take-control" || payload.type === "release-control") {
      if (payload.type === "take-control") this.turns.take(id);
      else this.turns.release(id);
      this.announce();
    } else if (this.isController(id)) {
      this.handlers().onControl(payload);
    }
  }

  /** 이 PC의 모니터가 가려졌는지 모든 게스트에게 알린다. */
  tellCover(state: CoverState) {
    this.covered = state.covered;
    for (const guest of this.guests.values()) this.sendCover(guest, state);
  }

  isController(from: string | undefined) {
    return (from ?? this.newest) === this.turns.controller;
  }

  leave(id: string) {
    if (!this.guests.has(id)) return;
    this.disconnect(id);
    this.announce();
    this.handlers().onGuests(this.guests.size);
    if (this.guests.size === 0) this.handlers().onEmpty();
    else this.updateViewWidth();
  }

  closeAll() {
    for (const id of [...this.guests.keys()]) this.leave(id);
  }

  private disconnect(id: string) {
    const guest = this.guests.get(id);
    if (!guest) return;
    clearTimeout(guest.lostTimer);
    this.guests.delete(id);
    this.turns.leave(id);
    guest.peer.close();
  }

  private onConnectionState(guest: ConnectedGuest) {
    if (this.guests.get(guest.id) !== guest) return; // 이미 새 연결로 바뀐 뒤 늦게 온 이벤트
    const state = guest.peer.connectionState;
    if (state === "connected") {
      clearTimeout(guest.lostTimer);
      this.handlers().onConnected();
    } else if (state === "disconnected") {
      // 잠깐 끊긴 것일 수 있으므로 돌아올 시간을 준다.
      clearTimeout(guest.lostTimer);
      guest.lostTimer = setTimeout(() => this.leave(guest.id), GUEST_RETURN_MS);
    } else if (state === "failed") {
      this.leave(guest.id);
    }
  }

  private listenControl(guest: ConnectedGuest, channel: RTCDataChannel) {
    guest.control = channel;
    channel.onopen = () => {
      this.announce();
      this.sendCover(guest, { covered: this.covered });
    };
    channel.onmessage = ({ data }) => this.receive(guest.id, JSON.parse(data));
  }

  private listenFlow(guest: ConnectedGuest, channel: RTCDataChannel) {
    guest.flow = channel;
    channel.onopen = () => this.announce();
    channel.onmessage = ({ data }) => {
      if (this.isController(guest.id)) this.handlers().onFlow(JSON.parse(data));
    };
  }

  private sendCover({ control }: ConnectedGuest, state: CoverState) {
    if (control?.readyState === "open") control.send(JSON.stringify({ type: "screen-cover", ...state }));
  }

  private updateViewWidth() {
    const watching = [...this.guests.values()].filter((guest) => guest.mode === "screen");
    this.handlers().onViewWidth(captureWidth(watching.map((guest) => guest.viewWidth)));
  }

  /** 누가 제어하는지 모든 게스트와 이 PC에 알린다. */
  private announce() {
    for (const { id, control } of this.guests.values()) {
      if (control?.readyState !== "open") continue;
      control.send(JSON.stringify({ type: "control-state", controlling: this.isController(id) }));
    }
    this.handlers().onController(this.guests.get(this.turns.controller ?? "") ?? null);
  }
}

/**
 * 연결을 협상하기 전에 불러야 한다. macOS의 WebKit은 영상 인코더를 만드는 동안 메인 스레드를 기다리는데,
 * 그때 setParameters를 부르면 메인 스레드도 인코더를 기다려 앱이 영영 멈춘다.
 */
async function keepSharp(peer: RTCPeerConnection) {
  for (const sender of peer.getSenders()) {
    const parameters = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
    if (!parameters.encodings?.length) continue;
    parameters.encodings[0].maxBitrate = MAX_VIDEO_BITRATE;
    parameters.degradationPreference = "maintain-resolution";
    await sender.setParameters(parameters).catch((err) => console.warn("Video quality limit not applied:", err));
  }
}
