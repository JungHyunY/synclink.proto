import { io, Socket } from "socket.io-client";
import { iceServersOf } from "./iceServers";
import { watchRelay } from "./linkPath";
import { sendCandidate } from "./otherNetworks";
import { RECONNECT_DELAYS_MS, Reconnector } from "./reconnector";
import { CoverProblem, ScreenCover } from "./screenCover";
import { RemoteSession } from "../types/session";
import { preferH264 } from "./sdp";

export function startSecondarySession({
  sessionId: customSessionId,
  serverUrl,
  targetRoomId,
  targetPin,
  mode = "screen",
  onStream,
  onStatusChange,
  onClose,
  onPing,
  onViewOnly,
  onRelayed,
  onScreenCovered,
  onCoverProblem,
}: {
  sessionId?: string;
  serverUrl: string;
  targetRoomId: string;
  targetPin: string;
  mode?: "screen" | "flow";
  onStream: (stream: MediaStream) => void;
  onStatusChange: (status: string) => void;
  onClose: () => void;
  onPing: (ms: number) => void;
  onViewOnly: (viewOnly: boolean) => void;
  onRelayed: (relayed: boolean) => void;
  onScreenCovered: (covered: boolean) => void;
  onCoverProblem: (problem: CoverProblem) => void;
}): {
  sessionId: string;
  getSession: () => RemoteSession;
  sendControl: (payload: any) => void;
  toggleScreenCover: () => void;
  close: () => void;
} {
  const sessionId = customSessionId || `session_${targetRoomId.replace(/\s+/g, "")}_${Date.now()}`;
  let socket: Socket | null = null;
  let peer: RTCPeerConnection | null = null;
  let controlChannel: RTCDataChannel | null = null;
  let pingInterval: any = null;

  const sessionObj: RemoteSession = {
    id: sessionId,
    roomId: targetRoomId.replace(/\s+/g, ""),
    deviceName: `PC ${targetRoomId}`,
    pin: targetPin,
    mode,
    socket: null,
    peer: null,
    controlChannel: null,
    flowChannel: null,
    remoteStream: null,
    status: "Connecting...",
    ping: null,
    fps: 30,
    quality: 65,
    monitor: 0,
    isBlackScreen: false,
    viewOnly: false,
    relayed: false,
    guestCursor: { x: 0, y: 0, visible: false, clicking: false },
    createdAt: Date.now(),
  };

  const candidateQueue: RTCIceCandidateInit[] = [];
  let iceServers: RTCIceServer[] = [];

  const processCandidateQueue = async (pc: RTCPeerConnection) => {
    while (candidateQueue.length > 0) {
      const c = candidateQueue.shift();
      if (c) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(c));
        } catch (err) {
          console.warn(`[SecondarySession ${sessionId}] Process candidate queue error:`, err);
        }
      }
    }
  };

  const setStatus = (status: string) => {
    sessionObj.status = status;
    onStatusChange(status);
  };

  const authenticate = () => {
    socket?.emit("auth-connect", { roomId: sessionObj.roomId, password: targetPin, mode });
  };

  const screenCover = new ScreenCover({
    send: (enabled) => sendControl({ type: "toggle-blackscreen", enabled }),
    onCovered: (covered) => {
      sessionObj.isBlackScreen = covered;
      onScreenCovered(covered);
    },
    onProblem: onCoverProblem,
  });

  let rejoinAsViewer = false;
  const reconnector = new Reconnector({
    onWaiting: (attempt) => {
      rejoinAsViewer = sessionObj.viewOnly;
      screenCover.linkLost(sessionObj.viewOnly);
      setStatus(`재연결 중 (${attempt}/${RECONNECT_DELAYS_MS.length})`);
    },
    connect: () => {
      peer?.close();
      peer = null;
      if (socket?.connected) authenticate();
    },
    onGiveUp: () => close(),
  });
  reconnector.start();

  const onHostMessage = (message: MessageEvent) => {
    const payload = JSON.parse(message.data);
    if (payload.type === "session-replaced") close(); // 한 번에 한 명만 받는 예전 버전의 호스트가 보낸다
    if (payload.type === "screen-cover") screenCover.received(payload);
    if (payload.type !== "control-state") return;
    if (payload.controlling && rejoinAsViewer) {
      rejoinAsViewer = false;
      sendControl({ type: "release-control" });
      return;
    }
    sessionObj.viewOnly = !payload.controlling;
    onViewOnly(sessionObj.viewOnly);
  };

  const createPeer = (hostTargetId: string) => {
    peer?.close();
    const pc = new RTCPeerConnection({ iceServers });
    peer = pc;
    sessionObj.peer = pc;

    // Note: Answerer (guest) automatically gets matching receiver transceiver on setRemoteDescription(offer).
    // Pre-adding a local transceiver before setRemoteDescription causes transceiver direction mismatch in Chromium.

    const ctrl = pc.createDataChannel("synclink-control", { ordered: true });
    controlChannel = ctrl;
    sessionObj.controlChannel = ctrl;
    ctrl.onmessage = onHostMessage;

    pc.ondatachannel = (e) => {
      if (e.channel.label === "synclink-control") {
        e.channel.onmessage = onHostMessage;
        controlChannel = e.channel;
        sessionObj.controlChannel = e.channel;
      }
    };

    pc.onicecandidate = (e) => {
      if (e.candidate && socket?.connected) {
        sendCandidate(e.candidate, (candidate) => socket?.emit("ice-candidate", { target: hostTargetId, candidate }));
      }
    };

    pc.ontrack = (e) => {
      console.log(`[SecondarySession ${sessionId}] ontrack received:`, e.streams[0]);
      const stream = e.streams[0] || (e.track ? new MediaStream([e.track]) : null);
      if (!stream) return;
      sessionObj.remoteStream = stream;
      sessionObj.status = "Connected";

      if (e.track) {
        e.track.enabled = true;
        e.track.onmute = () => console.warn(`[SecondarySession ${sessionId}] track muted`);
        e.track.onunmute = () => {
          console.log(`[SecondarySession ${sessionId}] track unmuted`);
          sessionObj.remoteStream = stream;
          sessionObj.status = "Connected";
          onStatusChange("Connected");
          onStream(stream);
        };
      }

      onStatusChange("Connected");
      onStream(stream);
    };

    pc.onconnectionstatechange = () => {
      console.log(`[SecondarySession ${sessionId}] WebRTC state:`, pc.connectionState);
      if (peer !== pc) return; // 이미 새 연결로 바뀐 뒤 늦게 온 이벤트
      if (pc.connectionState === "connected") {
        reconnector.connected();
        setStatus("Connected");
      } else if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
        reconnector.lost();
      }
    };

    return pc;
  };

  // 1. 전용 Socket.io 연결
  socket = io(serverUrl, {
    transports: ["websocket", "polling"],
    timeout: 8000,
  });
  sessionObj.socket = socket;

  socket.on("connect", () => {
    console.log(`[SecondarySession ${sessionId}] Socket connected:`, socket?.id);
    // 서버와의 연결만 끊겼다 돌아온 것이면 살아 있는 P2P 세션을 그대로 쓴다.
    if (peer?.connectionState !== "connected") authenticate();
  });

  socket.on("auth-response", (res: any) => {
    if (res.success && res.roomId) {
      iceServers = iceServersOf(res);
      sessionObj.deviceName = res.deviceName || `PC ${res.roomId}`;
      setStatus("Authenticating WebRTC...");
    } else {
      console.warn(`[SecondarySession ${sessionId}] Auth failed:`, res.error);
      if (reconnector.active && res.error?.includes("오프라인")) {
        reconnector.lost();
        return;
      }
      setStatus(res.error || "Auth Failed");
      close();
    }
  });

  socket.on("offer", async (payload: any) => {
    console.log(`[SecondarySession ${sessionId}] Offer received from host:`, payload.caller);
    const pc = createPeer(payload.caller);

    try {
      const rawSdp = payload.sdp?.sdp || payload.sdp;
      const sdpType = payload.sdp?.type || "offer";
      const remoteOffer = {
        type: sdpType,
        sdp: preferH264(rawSdp || ""),
      } as RTCSessionDescriptionInit;
      await pc.setRemoteDescription(new RTCSessionDescription(remoteOffer));
      await processCandidateQueue(pc);
      const answer = await pc.createAnswer();
      const prioritizedAnswer = {
        type: answer.type,
        sdp: preferH264(answer.sdp || ""),
      } as RTCSessionDescriptionInit;
      await pc.setLocalDescription(prioritizedAnswer);

      socket?.emit("answer", {
        target: payload.caller,
        sdp: prioritizedAnswer,
      });
    } catch (e) {
      console.error(`[SecondarySession ${sessionId}] Offer/Answer error:`, e);
    }
  });

  socket.on("ice-candidate", async (payload: any) => {
    if (payload.candidate) {
      if (peer && peer.remoteDescription) {
        try {
          await peer.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch (err) {
          console.warn(`[SecondarySession ${sessionId}] Add ICE candidate error:`, err);
        }
      } else {
        candidateQueue.push(payload.candidate);
      }
    }
  });

  socket.on("host-offline", () => {
    if (peer?.connectionState !== "connected") reconnector.lost();
  });

  socket.on("disconnect", () => {
    console.log(`[SecondarySession ${sessionId}] Socket disconnected`);
  });

  // Ping 측정 타이머
  pingInterval = setInterval(() => {
    if (socket?.connected) {
      const start = Date.now();
      socket.emit("ping-check", start, () => {
        const latency = Date.now() - start;
        sessionObj.ping = latency;
        onPing(latency);
      });
    }
  }, 2500);

  const stopWatchingRelay = watchRelay(() => peer, (relayed) => {
    sessionObj.relayed = relayed;
    onRelayed(relayed);
  });

  const sendControl = (payload: any) => {
    // 화면 배치가 바뀔 때도 화질 요청이 오므로, 중계 중에는 여기서 한 번에 막는다.
    if (payload.type === "change-quality" && sessionObj.relayed) payload = { ...payload, quality: 65, fps: 30 };
    if (controlChannel && controlChannel.readyState === "open") {
      try {
        controlChannel.send(JSON.stringify(payload));
        return;
      } catch (err) {
        console.warn(`[SecondarySession ${sessionId}] DataChannel send error:`, err);
      }
    }
    if (socket && socket.connected) {
      socket.emit("control-event", {
        ...payload,
        targetRoom: sessionObj.roomId,
      });
    }
  };

  const close = () => {
    reconnector.stop();
    screenCover.sessionEnded();
    clearInterval(pingInterval);
    stopWatchingRelay();
    if (peer) {
      peer.close();
      peer = null;
    }
    if (controlChannel) {
      controlChannel.close();
      controlChannel = null;
    }
    if (socket) {
      socket.emit("guest-disconnect", { roomId: sessionObj.roomId });
      socket.disconnect();
      socket = null;
    }
    sessionObj.status = "Disconnected";
    onClose();
  };

  return {
    sessionId,
    getSession: () => sessionObj,
    sendControl,
    toggleScreenCover: () => screenCover.toggle(),
    close,
  };
}
