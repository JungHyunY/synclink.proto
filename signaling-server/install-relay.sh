#!/usr/bin/env bash
# ==============================================================================
# SyncLink - 중계 서버(coturn) 설치
# 두 기기가 직접 연결되지 못할 때만 암호화된 화면을 대신 전달한다.
# 사용법: sudo bash install-relay.sh <이 서버의 도메인 또는 공인 IP>
# ==============================================================================
set -euo pipefail

HOST="${1:-}"
if [ "$EUID" -ne 0 ] || [ -z "$HOST" ]; then
  echo "사용법: sudo bash install-relay.sh <이 서버의 도메인 또는 공인 IP>"
  exit 1
fi

PORT=3478
FIRST=49152
LAST=49351

echo "[1/4] coturn 설치"
if command -v apt-get >/dev/null 2>&1; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq coturn >/dev/null
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y -q coturn || { dnf install -y -q epel-release && dnf install -y -q coturn; }
elif command -v yum >/dev/null 2>&1; then
  yum install -y -q coturn || { yum install -y -q epel-release && yum install -y -q coturn; }
else
  echo "apt, dnf, yum이 없어 설치할 수 없습니다. coturn을 직접 설치한 뒤 다시 실행해 주세요."
  exit 1
fi

echo "[2/4] 설정"
CONF=/etc/turnserver.conf
[ -d /etc/coturn ] && CONF=/etc/coturn/turnserver.conf
# 다시 실행해도 비밀 값은 그대로 둔다.
SECRET="$(sed -n 's/^static-auth-secret=//p' "$CONF" 2>/dev/null | head -1 || true)"
[ -n "$SECRET" ] || SECRET="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
[ -f "$CONF" ] && [ ! -f "$CONF.before-synclink" ] && cp -p "$CONF" "$CONF.before-synclink"

PUBLIC="$(getent ahostsv4 "$HOST" | awk 'NR == 1 { print $1 }' || true)"
LOCAL="$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)"
if [ -z "$PUBLIC" ] || [ -z "$LOCAL" ]; then
  echo "$HOST 또는 이 서버의 주소를 알 수 없습니다."
  exit 1
fi

{
  cat <<CONFIG
# SyncLink install-relay.sh가 만든 파일
listening-ip=$LOCAL
relay-ip=$LOCAL
listening-port=$PORT
min-port=$FIRST
max-port=$LAST
realm=$HOST
fingerprint
use-auth-secret
static-auth-secret=$SECRET
no-tls
no-dtls
no-cli
no-multicast-peers
syslog
# 한 사람이 서버를 독차지하지 못하게 한다. max-bps는 초당 바이트로, 20Mbps다.
user-quota=24
max-bps=2500000
# 중계 서버를 거쳐 이 서버나 사내망에 접속하지 못하게 한다.
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
CONFIG
  # 공유기나 클라우드 뒤에 있으면 밖에서 보이는 주소를 알려 줘야 한다.
  if [ "$PUBLIC" != "$LOCAL" ]; then echo "external-ip=$PUBLIC/$LOCAL"; fi
} > "$CONF"
chown root:"$(id -gn turnserver 2>/dev/null || id -gn coturn 2>/dev/null || echo root)" "$CONF"
chmod 640 "$CONF"
[ -f /etc/default/coturn ] && sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn

echo "[3/4] 방화벽"
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow $PORT/udp >/dev/null
  ufw allow $PORT/tcp >/dev/null
  ufw allow $FIRST:$LAST/udp >/dev/null
elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
  firewall-cmd -q --permanent --add-port=$PORT/udp --add-port=$PORT/tcp --add-port=$FIRST-$LAST/udp
  firewall-cmd -q --reload
else
  echo "  켜져 있는 ufw나 firewalld가 없어 건너뜁니다."
fi

echo "[4/4] 시작"
systemctl enable -q coturn
systemctl restart coturn
sleep 2
if ! systemctl is-active --quiet coturn; then
  echo "coturn이 시작되지 않았습니다. 확인: journalctl -u coturn -n 30"
  exit 1
fi

cat <<DONE

중계 서버가 켜졌습니다.

1. 클라우드나 회사 방화벽에서 이 서버로 들어오는 포트를 열어 주세요.
   UDP $PORT, TCP $PORT, UDP $FIRST-$LAST

2. SyncLink 서버를 실행하는 계정에서 아래처럼 다시 시작해 주세요. 비밀 값이므로 공유하지 마세요.
   TURN_HOST=$HOST TURN_SECRET=$SECRET pm2 restart <앱 이름> --update-env && pm2 save
DONE
