# Yoonikon SyncLink (Community Edition)

> **오픈소스 초저지연 WebRTC P2P 원격 데스크톱 & 가상 KVM(Flow) 솔루션**  
> Windows와 macOS 간 원격 화면 제어, 마우스/키보드 공유, 그리고 Multi-Model AI 스마트 클립보드를 제공합니다.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Tauri: v2](https://img.shields.io/badge/Tauri-v2.0-24C8D8.svg)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Tokio_|_rdev-DEA584.svg)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-v19-61DAFB.svg)](https://react.dev/)

[ 🌐 English Documentation ](README.md)

---

## 📌 개요

**Yoonikon SyncLink**는 개발자, 멀티 PC 사용자, 파워 유저를 위한 가볍고 빠른 크로스 플랫폼 원격 제어 및 가상 KVM 도구입니다. **Tauri v2**와 **WebRTC**를 기반으로 구현되어 외부 상용 중계 서버나 유료 구독료 없이 Windows와 macOS 간 다이렉트 60 FPS P2P 통신을 지원합니다.

```
┌─────────────────┐        WebSocket 시그널링 (Port 5963)       ┌─────────────────┐
│ Windows / macOS │ <─────────────────────────────────────────> │ Windows / macOS │
│   로컬 클라이언트 │                                             │    원격 호스트   │
│                 │ <=========================================> │                 │
└─────────────────┘       다이렉트 WebRTC P2P (화면 & 입력 제어)   └─────────────────┘
```

---

## ✨ 핵심 기능

* **초저지연 WebRTC P2P 다이렉트 연결**: 외부 중계 서버 없이 양쪽 PC가 STUN 홀펀칭으로 직접 통신하여 딜레이가 거의 없는 60 FPS 고화질 원격 제어를 실현합니다.
* **🌊 SyncLink Flow (크로스 플랫폼 가상 KVM)**: Microsoft Mouse Without Borders의 감성을 Windows와 macOS 간에도 그대로 지원합니다. 모니터 가장자리로 마우스 커서를 밀면 인접 PC로 제어권이 부드럽게 넘어가 단일 키보드/마우스로 다중 컴퓨터를 동시에 조작할 수 있습니다.
* **🤖 Multi-Model AI 스마트 클립보드**:
  * 단축키(`Ctrl+Space`) 한 번으로 터미널 에러 로그 분석, 코드 리뷰, 다국어 번역을 즉시 수행합니다.
  * 사용자 환경에 맞추어 4대 AI 엔진을 자유롭게 선택할 수 있습니다:
    * **Google Gemini**: 공식 API (`gemini-1.5-flash`, `gemini-2.0-flash`)
    * **OpenAI & 호환 모델**: OpenAI, DeepSeek, Groq, vLLM (커스텀 Base URL 지원)
    * **Ollama (로컬 오프라인)**: API 키 불필요, 100% 무료 및 완벽한 오프라인 프라이버시 (`localhost:11434`)
    * **Anthropic Claude**: 최고 수준의 추론 성능 (`claude-3-5-haiku`)
* **네이티브 시스템 트레이 & 스마트 윈도우 관리**:
  * 시스템 트레이(`TrayIconBuilder`) 백그라운드 상주 및 복원/종료 메뉴 지원.
  * 창 닫기 시 **[취소]**, **[완전 종료]**, **[트레이로 최소화]** 3-Way 확인 모달을 통해 의도하지 않은 접속 끊김을 방지합니다.
* **스마트 전원 & 화면 관리**:
  * 무인 대기 시 OS의 화면 절전 타이머를 정상 허용하여 모니터 수명 연장 및 전력 절약을 돕습니다.
  * 원격 세션 연결 시 꺼져 있던 모니터를 즉시 원샷으로 깨워 정상 조작을 가능하게 합니다.
* **멀티 세션 탭 뷰포트**: 최대 3대의 원격 호스트에 동시 접속하여 탭 형태로 간편하게 전환하며 모니터링 및 제어할 수 있습니다.
* **실시간 양방향 클립보드 공유**: 윈도우에서 `Ctrl+C` 복사 후 맥에서 `Cmd+V` 붙여넣기 시 즉시 텍스트가 전송됩니다.
* **간편한 셀프 호스팅**: Docker, 윈도우 배치 스크립트, 리눅스 원클릭 스크립트로 자체 시그널링 서버를 1분 안에 구축할 수 있습니다.

---

## 📥 클라이언트 다운로드

운영체제에 맞는 최신 빌드 바이너리를 다운로드하여 설치 없이 즉시 실행할 수 있습니다.

| 운영체제 (OS) | 파일 형식 | 다운로드 |
| :--- | :---: | :--- |
| **Windows 10 / 11** (포터블 실행형) | `.exe` | [**⬇️ Windows 실행 파일 (.exe) 받기**](https://github.com/JungHyunY/synclink.proto/releases/latest) |
| **Windows 10 / 11** (시스템 설치형) | `.msi` | [**⬇️ Windows 설치 패키지 (.msi) 받기**](https://github.com/JungHyunY/synclink.proto/releases/latest) |
| **macOS** (Apple Silicon M1/M2/M3/M4) | `.dmg` | [**⬇️ macOS 디스크 이미지 (.dmg) 받기**](https://github.com/JungHyunY/synclink.proto/releases/latest) |

> 💡 **macOS 보안 안내**:  
> 애플 유료 개발자 인증서가 없는 오픈소스 바이너리 특성상 Gatekeeper 보안 경고가 발생할 수 있습니다. 앱을 `/Applications` 폴더로 이동한 후 터미널에서 다음 명령어를 실행하십시오.
> ```bash
> xattr -cr /Applications/SyncLink.app
> ```
> *(또는 `시스템 설정 > 개인정보 보호 및 보안 > 보안` 하단의 **[확인 없이 열기]**를 클릭할 수 있습니다)*.  
> 원활한 제어를 위해 **손쉬운 사용(Accessibility)** 및 **화면 기록(Screen Recording)** 권한을 허용해 주세요.

---

## ⚡ 빠른 시작 가이드

### 1단계: 시그널링 서버 구동 (택 1)

P2P 연결 조율을 위해 시그널링 서버를 구동합니다. 실제 영상 및 클립보드 데이터는 서버를 통과하지 않습니다.

#### 방법 A: Windows 간편 실행
1. [Node.js](https://nodejs.org/) (LTS 버전 권장) 설치 확인.
2. `signaling-server` 폴더 내 **`start-windows.bat`** 파일을 더블 클릭하여 실행합니다.  
   *(의존 패키지 자동 설치 및 5963 방화벽 포트 자동 개방)*
3. 콘솔에 출력되는 서버 IP(예: `http://192.168.0.15:5963`)를 확인합니다.

#### 방법 B: Docker 컨테이너
```bash
cd signaling-server
docker compose up -d
```

#### 방법 C: 리눅스 서버 설치 (Ubuntu / Debian / 개인 VPS)
```bash
curl -fsSL https://raw.githubusercontent.com/JungHyunY/synclink.proto/main/signaling-server/install.sh | sudo bash
```

> nginx, Caddy 같은 리버스 프록시 뒤에서 실행할 때는 `TRUST_PROXY=1`과 `HOST=127.0.0.1`을 설정하세요. `TRUST_PROXY=1`은 PIN 차단에 실제 접속자 주소를 쓰게 하고, `HOST=127.0.0.1`은 프록시만 서버에 닿게 합니다(이때 서버는 방화벽을 열지 않습니다). 직접 접속하는 환경에서는 둘 다 설정하지 마세요.

---

### 2단계: 클라이언트 실행 및 접속

1. 양쪽 PC에서 다운로드한 SyncLink를 실행합니다.
2. **[설정] 탭**에서 1단계에서 구동한 시그널링 서버 주소(예: `http://192.168.0.15:5963`)를 입력하고 저장합니다.
3. **[원격 접속] 탭**에서 상대 PC의 9자리 기기 ID와 4자리 PIN 번호를 입력합니다.
4. **화면 제어** 또는 **SyncLink Flow (가상 KVM)**를 선택한 후 **접속** 버튼을 클릭합니다.

---

## 🛠️ 개발 환경 구축 및 직접 빌드

### 요구 사항
* [Node.js](https://nodejs.org/) 18 이상 및 npm
* [Rust](https://www.rust-lang.org/) 최신 Stable 툴체인 및 Cargo
* OS별 C++ 빌드 환경 (Windows: Visual Studio C++ 빌드 도구 / macOS: Xcode Command Line Tools)

### 1. 시그널링 서버 실행
```bash
cd signaling-server
npm install
npm start
```

### 2. 데스크톱 클라이언트 개발 모드 실행
```bash
cd client
npm install
npm run tauri dev
```

### 3. 프로덕션 패키징 빌드
```bash
cd client
npm run tauri build
```

---

## 💚 Support & 후원 안내

SyncLink는 100% 무료 오픈소스(MIT)로 개발되고 있습니다. SyncLink가 유용하셨다면 원하시는 방식으로 개발을 응원해 주세요!

* ⭐ **GitHub Star**: 무료 후원 ([GitHub 저장소 Star 누르기](https://github.com/JungHyunY/synclink.proto))
* 🧋 **Buy Me a Coffee**: 개발자에게 커피 한 잔 선물하기 ([buymeacoffee.com/tpp6347](https://buymeacoffee.com/tpp6347))
* ☕ **Ko-fi**: 간편 팁 후원 ([ko-fi.com/tpp6347](https://ko-fi.com/tpp6347))
* 🐙 **GitHub Sponsors**: 정기/1회성 공식 후원 ([github.com/sponsors/JungHyunY](https://github.com/sponsors/JungHyunY))
* ₿ **가상자산(Crypto) 후원**:
  * **비트코인 (BTC / Bitcoin 네트워크)**: `1GLmERxFPSVZ6f7Sb71i2gcnfsBVE1hgHH`
  * **이더리움 (ETH / ERC-20)**: `0x587131ab08876de4abecf0af54d4ee4a9b2a45cb`
  * **테더 USDT (Tron 네트워크 / TRC-20)**: `TWKthRWqNkaBeh8ota4Fv7ZSFRDDU2uM1Z`
  * **솔라나 / USDC (Solana 네트워크)**: `9P9FucxWbRu7yjLzUf6o2b8WcpaR4QLEzYQv7ypHci7K`

---

## 📜 라이선스

본 프로젝트는 [MIT 라이선스](LICENSE)에 따라 배포됩니다.
