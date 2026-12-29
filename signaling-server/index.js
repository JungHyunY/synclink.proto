const http = require("http");
const https = require("https");
const fs = require("fs");
const { Server } = require("socket.io");
const { exec } = require("child_process");
const { createHmac } = require("crypto");
const os = require("os");

const PORT = process.env.PORT || 5963;
const SSL_KEY_PATH = process.env.SSL_KEY_PATH || "";
const SSL_CERT_PATH = process.env.SSL_CERT_PATH || "";

// Map<roomId, { hostSocketId, password, deviceName, online, guests, waitingHosts }>
// waitingHosts: 기존 연결이 끝나면 이어받을 호스트 등록. Map<socketId, 등록 함수>
const rooms = new Map();

// ─── 1. 보안: 무차별 대입(Brute-Force) 방지 Rate Limiting ───
// Map<clientIp_roomId, { failedCount, lockUntil, lastFailure }>
const authRateLimits = new Map();
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 30 * 1000; // 첫 차단 30초. 이후 틀릴 때마다 두 배
const MAX_LOCKOUT_MS = 15 * 60 * 1000;
const FORGET_FAILURES_MS = 24 * 60 * 60 * 1000;
// X-Forwarded-For는 보내는 쪽이 마음대로 쓸 수 있으므로, 앞단에 리버스 프록시를 둔 경우에만 1로 설정한다.
const TRUST_PROXY = process.env.TRUST_PROXY === "1";

function getClientIp(socket) {
  // 마지막 값이 가장 가까운 프록시가 직접 확인한 주소다.
  const forwarded = TRUST_PROXY && socket.handshake.headers["x-forwarded-for"]?.split(",").pop().trim();
  return forwarded || socket.handshake.address || "unknown";
}

function lockoutMs(failedCount) {
  if (failedCount < MAX_FAILED_ATTEMPTS) return 0;
  return Math.min(LOCKOUT_MS * 2 ** (failedCount - MAX_FAILED_ATTEMPTS), MAX_LOCKOUT_MS);
}

// 오래된 실패 기록 정리 (메모리 누수 방지)
setInterval(() => {
  const now = Date.now();
  for (const [key, record] of authRateLimits.entries()) {
    if (now - record.lastFailure > FORGET_FAILURES_MS) {
      authRateLimits.delete(key);
    }
  }
}, 60 * 1000).unref();

// ─── 2. STUN / TURN ICE 서버 목록 ───
const STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];
const RELAY_LOGIN_HOURS = 12;

/**
 * 한 사람이 이번 세션에 쓸 ICE 서버. 직접 연결이 막힌 네트워크에서는 중계 서버(coturn)를 거친다.
 * TURN_HOST와 TURN_SECRET은 install-relay.sh가 알려 준다. 비밀 값은 보내지 않고, 곧 만료되는 접속 정보만 만들어 준다.
 */
function iceServersFor(socketId) {
  const { TURN_HOST, TURN_SECRET } = process.env;
  if (!TURN_HOST || !TURN_SECRET) return STUN_SERVERS;
  const username = `${Math.floor(Date.now() / 1000) + RELAY_LOGIN_HOURS * 3600}:${socketId}`;
  return [
    ...STUN_SERVERS,
    {
      urls: [`turn:${TURN_HOST}:3478?transport=udp`, `turn:${TURN_HOST}:3478?transport=tcp`],
      username,
      credential: createHmac("sha1", TURN_SECRET).update(username).digest("base64"),
    },
  ];
}

// ─── OS 방화벽 인바운드 포트 자동 개방 (Linux UFW / firewalld / Windows netsh) ───
function autoOpenFirewallPort(port) {
  const platform = os.platform();
  let cmd = "";

  if (platform === "linux") {
    cmd = `(command -v ufw >/dev/null 2>&1 && ufw allow ${port}/tcp) || (command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --zone=public --add-port=${port}/tcp --permanent && firewall-cmd --reload) || (command -v iptables >/dev/null 2>&1 && iptables -I INPUT -p tcp --dport ${port} -j ACCEPT)`;
  } else if (platform === "win32") {
    cmd = `netsh advfirewall firewall add rule name="SyncLink_Signaling_${port}" dir=in action=allow protocol=TCP localport=${port}`;
  }

  if (cmd) {
    exec(cmd, (err) => {
      if (err) {
        console.log(`ℹ️ [Firewall] 자동 방화벽 개방 건너뜀 (수동 설정 또는 root/관리자 권한 필요)`);
      } else {
        console.log(`🔓 [Firewall] OS 방화벽 포트 ${port}/TCP 인바운드 허용 완료`);
      }
    });
  }
}

// ─── HTTP / HTTPS 서버 핸들러 ───
const requestHandler = (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  // 1) Health Check
  if (req.url === "/health" || req.url === "/ping" || req.url === "/") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        status: "ok",
        service: "synclink-signaling",
        version: "1.0.1",
        roomsOnline: rooms.size,
        protocol: isHttps ? "https" : "http",
        timestamp: Date.now(),
      })
    );
    return;
  }

  // 2) STUN 목록 엔드포인트 (/ice-servers). 중계 서버 접속 정보는 PIN을 통과한 세션에만 준다.
  if (req.url === "/ice-servers") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ iceServers: STUN_SERVERS }));
    return;
  }

  res.writeHead(404);
  res.end("Not Found");
};

// ─── 4. HTTPS (WSS) 자동 감지 및 인스턴스 초기화 ───
let server;
let isHttps = false;

if (
  SSL_KEY_PATH &&
  SSL_CERT_PATH &&
  fs.existsSync(SSL_KEY_PATH) &&
  fs.existsSync(SSL_CERT_PATH)
) {
  try {
    const sslOptions = {
      key: fs.readFileSync(SSL_KEY_PATH),
      cert: fs.readFileSync(SSL_CERT_PATH),
    };
    server = https.createServer(sslOptions, requestHandler);
    isHttps = true;
    console.log(`🔒 [SSL] HTTPS / WSS 보안 소켓 모드로 활성화되었습니다.`);
  } catch (sslErr) {
    console.warn(`⚠️ [SSL] 인증서 로드 실패, HTTP 모드로 폴백합니다:`, sslErr.message);
    server = http.createServer(requestHandler);
  }
} else {
  server = http.createServer(requestHandler);
}

const io = new Server(server, {
  cors: { origin: "*" },
  transports: ["websocket", "polling"],
  // 네트워크가 끊긴 호스트를 25초 안에 알아낸다. 응답을 기다리는 시간은 기본값(20초) 그대로다.
  pingInterval: 5000,
  pingTimeout: 20000,
});

/**
 * 어느 주소에서 듣고 방화벽을 열지. 리버스 프록시(nginx, Caddy) 뒤에서는 HOST=127.0.0.1로 두어
 * 같은 컴퓨터의 프록시만 닿게 한다. 그때는 밖에서 올 접속이 없으므로 방화벽도 열지 않는다.
 */
function binding(env) {
  const host = env.HOST || "0.0.0.0";
  return { host, openFirewall: !["127.0.0.1", "::1", "localhost"].includes(host) };
}

function start() {
  const { host, openFirewall } = binding(process.env);
  if (openFirewall) autoOpenFirewallPort(PORT);
  server.listen(PORT, host, () => {
    const protocol = isHttps ? "https" : "http";
    const nets = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(nets)) {
      for (const net of nets[name]) {
        if (net.family === "IPv4" && !net.internal) {
          ips.push(net.address);
        }
      }
    }

    console.log("\n=======================================================");
    console.log(`  🚀 Yoonikon SyncLink Signaling Server v1.0.1 [${isHttps ? "WSS/HTTPS" : "WS/HTTP"}]`);
    console.log("=======================================================");
    console.log(`  📡 [Local Host]  ${protocol}://localhost:${PORT}`);
    if (!openFirewall) {
      console.log(`  [This PC only]  ${protocol}://${host}:${PORT} (리버스 프록시의 주소로 접속하세요)`);
    } else if (ips.length > 0) {
      ips.forEach((ip) => {
        console.log(`  🌐 [Network IP]  ${protocol}://${ip}:${PORT}`);
      });
    } else {
      console.log(`  🌐 [Network IP]  ${protocol}://0.0.0.0:${PORT}`);
    }
    console.log(`  🛡️ [Security]    PIN ${MAX_FAILED_ATTEMPTS}회 오류 시 ${LOCKOUT_MS / 1000}초부터 최대 ${MAX_LOCKOUT_MS / 60000}분까지 자동 차단`);
    console.log(`  🌐 [중계 서버]   ${process.env.TURN_HOST && process.env.TURN_SECRET ? process.env.TURN_HOST : "없음 (직접 연결만 가능, install-relay.sh 참고)"}`);
    console.log("=======================================================");
    console.log("  💡 원격 접속할 기기의 [설정] 탭에 위 주소를 입력하세요.");
    console.log("=======================================================\n");
  });
}

/** 이 소켓이 PIN을 통과한 방이면 호스트의 소켓 ID, 아니면 null. */
function hostFor(socket, roomId) {
  const room = rooms.get(roomId);
  return room && room.guests.has(socket.id) ? room.hostSocketId : null;
}

/** WebRTC 신호는 호스트와 그 호스트에 인증한 게스트 사이에서만 오간다. */
function arePeers(socketId, targetId) {
  for (const room of rooms.values()) {
    if (room.hostSocketId === socketId && room.guests.has(targetId)) return true;
    if (room.hostSocketId === targetId && room.guests.has(socketId)) return true;
  }
  return false;
}

io.on("connection", (socket) => {
  const clientIp = getClientIp(socket);

  // 형식이 잘못된 메시지 하나로 서버 전체가 멈추지 않도록, 객체가 아닌 내용은 버린다.
  const onMessage = (event, handler) =>
    socket.on(event, (payload) => {
      if (payload && typeof payload === "object") handler(payload);
    });

  // 호스트가 여러 게스트를 구분할 수 있도록 보낸 쪽을 서버가 적는다.
  const signed = (payload) => ({ ...payload, from: socket.id });

  console.log(`🔌 Client connected: ${socket.id} (IP: ${clientIp})`);

  // 1. Host 등록 (무인 접속용 PIN/비밀번호 포함)
  onMessage("register-host", registerHost);

  function registerHost({ roomId, password, deviceName }) {
    if (typeof roomId !== "string" || !roomId) return;
    const existing = rooms.get(roomId);
    if (existing && existing.online && existing.hostSocketId !== socket.id) {
      const activeHostSocket = io.sockets.sockets.get(existing.hostSocketId);
      if (activeHostSocket && activeHostSocket.connected) {
        // 같은 앱의 중복 창이거나, 네트워크가 끊겼다 돌아온 호스트다. 후자라면 기존 연결은 곧 끊긴다.
        existing.waitingHosts.set(socket.id, () => registerHost({ roomId, password, deviceName }));
        console.log(`⏳ Host Registration waiting for Room ${roomId}: Active host ${existing.hostSocketId} already registered.`);
        socket.emit("host-registered", {
          success: true,
          roomId,
          note: "Existing active host preserved",
        });
        return;
      }
    }

    rooms.set(roomId, {
      hostSocketId: socket.id,
      password: password || "",
      deviceName: deviceName || "Remote Host",
      online: true,
      guests: existing ? existing.guests : new Set(),
      waitingHosts: existing ? existing.waitingHosts : new Map(),
    });
    console.log(`🖥️ Host Registered -> Room ID: ${roomId} [${deviceName}]`);
    socket.emit("host-registered", { success: true, roomId });
  }

  // 2. Guest 인증 및 접속 요청 (무차별 대입 차단 적용)
  onMessage("auth-connect", ({ roomId, password, mode }) => {
    const rateLimitKey = `${clientIp}_${roomId}`;
    const limitRecord = authRateLimits.get(rateLimitKey);
    const now = Date.now();

    // 락아웃 확인
    if (limitRecord && limitRecord.lockUntil && limitRecord.lockUntil > now) {
      const remainingSec = Math.ceil((limitRecord.lockUntil - now) / 1000);
      console.log(`🚫 Auth Blocked: IP ${clientIp} is locked out for Room ${roomId} (${remainingSec}s left)`);
      socket.emit("auth-response", {
        success: false,
        error: `비밀번호 입력 ${limitRecord.failedCount}회 실패로 보안 차단되었습니다. ${remainingSec}초 후에 다시 시도해주세요.`,
      });
      return;
    }

    const room = rooms.get(roomId);
    if (!room || !room.online) {
      console.log(`❌ Auth Failed (Room not found or offline): ${roomId}`);
      socket.emit("auth-response", {
        success: false,
        error: "호스트가 오프라인이거나 기기 ID를 찾을 수 없어요.",
      });
      return;
    }

    if (!room.password || room.password !== password) {
      // 실패 횟수 누적
      const currentFails = (limitRecord ? limitRecord.failedCount : 0) + 1;
      const lockMs = lockoutMs(currentFails);

      authRateLimits.set(rateLimitKey, {
        failedCount: currentFails,
        lockUntil: now + lockMs,
        lastFailure: now,
      });

      console.log(
        `❌ Auth Failed (Wrong PIN) -> Room: ${roomId}, IP: ${clientIp}, Fails: ${currentFails}/${MAX_FAILED_ATTEMPTS}`
      );

      const errorMsg = lockMs
        ? `비밀번호를 ${currentFails}회 틀려 ${lockMs / 1000}초간 접속이 차단되었습니다.`
        : `비밀번호(PIN)가 일치하지 않아요. (실패 ${currentFails}/${MAX_FAILED_ATTEMPTS}회)`;

      socket.emit("auth-response", {
        success: false,
        error: errorMsg,
      });
      return;
    }

    // 인증 성공 시 Rate Limit 기록 초기화
    authRateLimits.delete(rateLimitKey);

    socket.data.joinedRoomId = roomId;
    room.guests.add(socket.id);

    console.log(
      `🔑 Auth Success: Guest (${socket.id}) -> Room: ${roomId} [Mode: ${mode || "screen"}]`
    );
    socket.emit("auth-response", {
      success: true,
      roomId,
      deviceName: room.deviceName,
      hostSocketId: room.hostSocketId,
      iceServers: iceServersFor(socket.id),
    });

    // Host에게 새 게스트가 연결되었음을 알림
    io.to(room.hostSocketId).emit("user-connected", {
      guestId: socket.id,
      mode: mode || "screen",
      iceServers: iceServersFor(room.hostSocketId),
    });
  });

  // 4. WebRTC 시그널링 (Offer / Answer / ICE Candidate)
  for (const event of ["offer", "answer", "ice-candidate"]) {
    onMessage(event, (payload) => {
      if (arePeers(socket.id, payload.target)) io.to(payload.target).emit(event, signed(payload));
    });
  }

  // ─── 3. 고빈도 제어 신호 최적화 ───
  // mousemove 등 고주기 스트리밍 이벤트가 서버 CPU와 대역폭을 잠식하지 않도록 필터링
  // 마우스 이동은 WebRTC P2P DataChannel로 통신하고, 시그널링 소켓으로는 비상 키/클릭 이벤트만 통과
  onMessage("control-event", (payload) => {
    if (payload.type === "mousemove") {
      // mousemove는 P2P DataChannel 전용이므로 서버 릴레이에서 드롭
      return;
    }
    const host = hostFor(socket, payload.targetRoom);
    if (host) io.to(host).emit("control-event", signed(payload));
  });

  // 6. 클립보드 텍스트 실시간 동기화 (게스트끼리는 전달하지 않는다)
  onMessage("clipboard-sync", (payload) => {
    const room = rooms.get(payload.targetRoom);
    if (room && room.hostSocketId === socket.id) {
      for (const guestId of room.guests) io.to(guestId).emit("clipboard-sync", payload);
      return;
    }
    const host = hostFor(socket, payload.targetRoom);
    if (host) io.to(host).emit("clipboard-sync", signed(payload));
  });

  // 7. 화질 및 FPS 실시간 변경 요청
  onMessage("quality-change", (payload) => {
    const host = hostFor(socket, payload.targetRoom);
    if (host) io.to(host).emit("quality-change", signed(payload));
  });

  // 8. RTT(지연시간) 측정을 위한 Ping
  socket.on("ping-check", (...args) => {
    const callback = args.find((a) => typeof a === "function");
    if (typeof callback === "function") {
      const payload = args.find((a) => typeof a !== "function");
      callback(payload !== undefined ? payload : Date.now());
    }
  });

  // 9. 게스트 명시적 세션 종료 처리
  onMessage("guest-disconnect", ({ roomId }) => {
    leaveRoom(roomId || socket.data.joinedRoomId);
  });

  // 10. 소켓 연결 해제 처리 (Host 또는 Guest 종료)
  socket.on("disconnect", () => {
    console.log(`❌ Client disconnected: ${socket.id}`);

    // 1) 호스트인 경우 방 정리
    for (const [roomId, room] of [...rooms]) {
      room.waitingHosts.delete(socket.id);
      if (room.hostSocketId === socket.id) {
        room.online = false;
        for (const guestId of room.guests) io.to(guestId).emit("host-offline", { roomId });
        rooms.delete(roomId);
        console.log(`🛑 Host disconnected, Room closed: ${roomId}`);
        // 가장 최근 등록이 이어받고 나머지는 다시 기다린다.
        for (const takeOver of [...room.waitingHosts.values()].reverse()) takeOver();
      }
    }

    // 2) 게스트인 경우 세션 정리
    for (const roomId of rooms.keys()) leaveRoom(roomId);
  });

  function leaveRoom(roomId) {
    const host = hostFor(socket, roomId);
    if (!host) return;
    rooms.get(roomId).guests.delete(socket.id);
    io.to(host).emit("guest-disconnected", { guestId: socket.id });
    console.log(`👋 Guest (${socket.id}) left Room: ${roomId}`);
  }
});

if (require.main === module) start();

module.exports = { server, io, binding };
