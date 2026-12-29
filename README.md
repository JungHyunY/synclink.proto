# Yoonikon SyncLink (Community Edition)

> **Open-Source Ultra-Low Latency WebRTC P2P Remote Desktop & Virtual KVM (Flow)**  
> Seamless cross-platform remote control and mouse/keyboard sharing between Windows and macOS with Multi-Model AI assistance.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Tauri: v2](https://img.shields.io/badge/Tauri-v2.0-24C8D8.svg)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Tokio_|_rdev-DEA584.svg)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-v19-61DAFB.svg)](https://react.dev/)

[ 🇰🇷 한국어 설명서 (Korean Documentation) ](README_KR.md)

---

## 📌 Overview

**Yoonikon SyncLink** is a modern, lightweight, open-source remote desktop and virtual KVM suite designed for developers, multi-computer setups, and power users. Built with **Tauri v2**, **Rust**, and **WebRTC**, it delivers 60 FPS direct P2P streaming between Windows and macOS without third-party subscription fees or relay servers.

```
┌─────────────────┐       WebSocket Signaling (Port 5963)       ┌─────────────────┐
│ Windows / macOS │ <─────────────────────────────────────────> │ Windows / macOS │
│   Local Host    │                                             │   Remote Host   │
│                 │ <=========================================> │                 │
└─────────────────┘       Direct WebRTC P2P (Video & Input)     └─────────────────┘
```

---

## 🚀 Key Features

* **Direct WebRTC P2P Low-Latency Streaming**: Sub-frame input responsiveness and 60 FPS streaming via direct UDP hole punching (STUN). Zero relay servers mean your video and keystrokes stay completely private.
* **🌊 SyncLink Flow (Cross-Platform Virtual KVM)**: Like Microsoft Mouse Without Borders, but cross-platform! Move your mouse cursor across the physical boundary between Windows and macOS to seamlessly switch active keyboard/mouse control.
* **🤖 Multi-Model AI Smart Clipboard**:
  * Analyze terminal errors, stack traces, and code snippets instantly using a global hotkey (`Ctrl+Space`).
  * Choose from 4 major providers:
    * **Google Gemini**: Official Generative Language API (`gemini-1.5-flash`, `gemini-2.0-flash`).
    * **OpenAI & Compatible**: OpenAI, DeepSeek, Groq, vLLM via customizable API Base URL.
    * **Ollama (Local Offline)**: 100% free, zero API key required, total offline privacy on `localhost:11434`.
    * **Anthropic Claude**: State-of-the-art reasoning with `claude-3-5-haiku`.
* **Native System Tray & Smart Window Management**:
  * Background resident system tray icon (`TrayIconBuilder`) with quick restore and quit options.
  * Three-way close confirmation dialog: **[Cancel]**, **[Exit Application]**, or **[Hide to Tray]**.
* **Intelligent Power & Display Management**:
  * Unattended standby allows OS display sleep to save energy and protect privacy.
  * Automatic one-shot display wakeup upon incoming remote session connection.
* **Multi-Session Tabbed Viewport**: Manage and monitor up to 3 simultaneous remote connections within a clean, unified tabbed interface.
* **Real-Time Bidirectional Clipboard**: Instant text synchronization across connected Windows and macOS workstations.
* **Zero-Config Self-Hosting**: Easily spin up your own lightweight WebSocket signaling server with Docker, Windows batch script, or Linux systemd.

---

## 📥 Downloads & Installation

Pre-built binaries are available for Windows and macOS:

| Platform | Format | Download Link |
| :--- | :---: | :--- |
| **Windows 10 / 11** (Portable) | `.exe` | [**⬇️ Download Windows Executable (.exe)**](https://github.com/JungHyunY/synclink.proto/releases/latest) |
| **Windows 10 / 11** (Installer) | `.msi` | [**⬇️ Download Windows Installer (.msi)**](https://github.com/JungHyunY/synclink.proto/releases/latest) |
| **macOS** (Apple Silicon M1/M2/M3/M4) | `.dmg` | [**⬇️ Download macOS Disk Image (.dmg)**](https://github.com/JungHyunY/synclink.proto/releases/latest) |

> 💡 **macOS Gatekeeper Notice**:  
> For open-source builds without paid Apple developer signing certificates, macOS Gatekeeper may display a security prompt. Move `SyncLink.app` to `/Applications` and run:
> ```bash
> xattr -cr /Applications/SyncLink.app
> ```
> *(Or navigate to `System Settings > Privacy & Security > Security` and click **Open Anyway**)*.  
> Please grant **Accessibility** and **Screen Recording** permissions when prompted.

---

## ⚡ Quick Start Guide

### Step 1: Run Signaling Server (Choose One)

The signaling server coordinates initial P2P connection handshakes. No video or clipboard payload passes through this server.

#### Option A: Windows (One-Click)
1. Ensure [Node.js](https://nodejs.org/) (LTS) is installed.
2. In the `signaling-server` directory, double-click **`start-windows.bat`**.  
   *(Installs dependencies and opens firewall port 5963 automatically)*.
3. Note the displayed network IP (e.g., `http://192.168.0.15:5963`).

#### Option B: Docker Container
```bash
cd signaling-server
docker compose up -d
```

#### Option C: Linux Server (Ubuntu / Debian / VPS)
```bash
curl -fsSL https://raw.githubusercontent.com/JungHyunY/synclink.proto/main/signaling-server/install.sh | sudo bash
```

> Behind a reverse proxy (nginx, Caddy), set `TRUST_PROXY=1` so that PIN lockouts use the real client address, and `HOST=127.0.0.1` so that only the proxy can reach the server (it then leaves the firewall alone). Leave both unset when clients connect directly.

---

### Step 2: Launch Client & Connect

1. Launch SyncLink on both machines.
2. Navigate to **[Settings]** and enter your signaling server address (e.g., `http://192.168.0.15:5963`).
3. Under the **[Connect]** tab, enter the remote machine's 9-digit Device ID and 4-digit PIN.
4. Select **Screen Control** or **SyncLink Flow (Virtual KVM)** and click **Connect**.

---

## 🛠️ Development & Building from Source

### Prerequisites
* [Node.js](https://nodejs.org/) 18+ & npm
* [Rust](https://www.rust-lang.org/) (latest stable) & Cargo
* Platform C++ build tools (Visual Studio C++ Build Tools on Windows / Xcode Command Line Tools on macOS)

### 1. Run Signaling Server
```bash
cd signaling-server
npm install
npm start
```

### 2. Run Desktop Client in Development Mode
```bash
cd client
npm install
npm run tauri dev
```

### 3. Build Production Packages
```bash
cd client
npm run tauri build
```

---

## 💚 Support & Sponsorship

SyncLink is 100% free and open-source software (MIT). If SyncLink enhances your daily workflow, consider supporting development:

* ⭐ **Star the Repository**: Free and greatly appreciated! ([GitHub Repo](https://github.com/JungHyunY/synclink.proto))
* 🧋 **Buy Me a Coffee**: [buymeacoffee.com/tpp6347](https://buymeacoffee.com/tpp6347)
* ☕ **Ko-fi**: [ko-fi.com/tpp6347](https://ko-fi.com/tpp6347)
* 🐙 **GitHub Sponsors**: [github.com/sponsors/JungHyunY](https://github.com/sponsors/JungHyunY)
* ₿ **Cryptocurrency**:
  * **Bitcoin (BTC)**: `1GLmERxFPSVZ6f7Sb71i2gcnfsBVE1hgHH`
  * **Ethereum (ETH / ERC-20)**: `0x587131ab08876de4abecf0af54d4ee4a9b2a45cb`
  * **Tether (USDT / TRC-20)**: `TWKthRWqNkaBeh8ota4Fv7ZSFRDDU2uM1Z`
  * **Solana (SOL / SPL)**: `9P9FucxWbRu7yjLzUf6o2b8WcpaR4QLEzYQv7ypHci7K`

---

## 📜 License

Distributed under the [MIT License](LICENSE).
