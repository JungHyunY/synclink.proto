import packageJson from "../package.json";
import { useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Monitor,
  Cast,
  Power,
  Hash,
  Shield,
  Key,
  Copy,
  Check,
  Settings as SettingsIcon,
  BookOpen,
  Laptop,
  Maximize2,
  Minimize2,
  Trash2,
  Plus,
  Activity,
  Wifi,
  Lock,
  Clipboard,
  Zap,
  Play,
  Square,
  Eye,
  EyeOff,
  RefreshCw,
  Server,
  Edit2,
  X,
  MousePointer,
  Keyboard,
  AlertCircle,
  Sun,
  Moon,
  ChevronUp,
  ChevronDown,
  Move,
  CheckCircle2,
  XCircle,
  Info,
  Sparkles,
  Globe,
  Code,
  HelpCircle,
  Sliders,
} from "lucide-react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./App.css";
import { SessionTabBar } from "./components/SessionTabBar";
import { RemoteViewport } from "./components/RemoteViewport";
import { NewSessionTab } from "./components/NewSessionTab";
import { GuideModal } from "./components/GuideModal";
import { TabItem, LayoutMode, ActivePane, RemoteSession, PendingNewSession } from "./types/session";
import { startSecondarySession } from "./services/secondarySession";

const DEFAULT_SERVER_URL = "";
const ICE_SERVERS = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ],
};

const openExternalLink = async (url: string) => {
  try {
    await openUrl(url);
    return;
  } catch (openerErr) {
    console.warn("Plugin-opener failed, trying native shell invoke:", openerErr);
  }

  try {
    await invoke("open_external_url", { url });
    return;
  } catch (invokeErr) {
    console.warn("Native shell invoke failed, trying window.open:", invokeErr);
  }

  try {
    window.open(url, "_blank", "noopener,noreferrer");
  } catch (winErr) {
    console.error("All URL open methods failed:", winErr);
  }
};

// WebRTC Cross-Platform H.264 SDP 우선 협상 유틸리티 (macOS WebKit <-> Windows Chromium 호환성 보장)
function preferH264(sdp: string): string {
  if (!sdp) return sdp;
  const lines = sdp.split(/\r\n|\n/);
  const mVideoIndex = lines.findIndex((l) => l.startsWith("m=video "));
  if (mVideoIndex === -1) return sdp;

  const mLine = lines[mVideoIndex];
  const parts = mLine.split(" ");
  if (parts.length <= 3) return sdp;

  const header = parts.slice(0, 3); // ["m=video", port, proto]
  const payloadTypes = parts.slice(3);

  // H264 payload types 찾기
  const h264Payloads: string[] = [];
  const otherPayloads: string[] = [];

  for (const pt of payloadTypes) {
    const isH264 = lines.some(
      (l) => l.startsWith(`a=rtpmap:${pt} H264/`) || l.startsWith(`a=rtpmap:${pt} h264/`)
    );
    if (isH264) {
      h264Payloads.push(pt);
    } else {
      otherPayloads.push(pt);
    }
  }

  if (h264Payloads.length === 0) return sdp;

  // H264 코덱을 m=video 헤더의 최우선 순위로 재배치
  lines[mVideoIndex] = `${header.join(" ")} ${[...h264Payloads, ...otherPayloads].join(" ")}`;
  return lines.join("\r\n");
}

function normalizeServerUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  return trimmed.replace(/\/+$/, "");
}

function maskServerUrl(url: string): string {
  if (!url || url.trim() === "") return "미설정";
  return url.replace(/(\d{1,3}\.\d{1,3}\.)\d{1,3}\.\d{1,3}/, "$1***.***");
}

interface SavedDevice {
  id: string;
  name: string;
  pin?: string;
  memo?: string;
  createdAt: number;
}

interface RecentDevice {
  id: string;
  name?: string;
  pin?: string;
  lastConnected: number;
}

// 9자리 무작위 기기 ID 생성기
function generateRandomDeviceId(): string {
  const num = Math.floor(100000000 + Math.random() * 900000000);
  return num.toString();
}

// 9자리 포맷팅 (123 456 789)
function formatDeviceId(id: string): string {
  const cleaned = id.replace(/\D/g, "");
  if (cleaned.length <= 3) return cleaned;
  if (cleaned.length <= 6) return `${cleaned.slice(0, 3)} ${cleaned.slice(3)}`;
  return `${cleaned.slice(0, 3)} ${cleaned.slice(3, 6)} ${cleaned.slice(6, 9)}`;
}

const CURRENT_VERSION = packageJson.version;

function compareVersions(v1: string, v2: string): number {
  const clean1 = (v1 || "").replace(/^v/, "").split(".").map(Number);
  const clean2 = (v2 || "").replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < Math.max(clean1.length, clean2.length); i++) {
    const num1 = clean1[i] || 0;
    const num2 = clean2[i] || 0;
    if (num1 > num2) return 1;
    if (num1 < num2) return -1;
  }
  return 0;
}

interface CustomDialogConfig {
  isOpen: boolean;
  type?: "info" | "success" | "warning" | "error" | "update";
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  neutralText?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
  onNeutral?: () => void;
}

function App() {
  // Navigation
  const [activeTab, setActiveTab] = useState<"connect" | "host" | "devices" | "settings">("connect");

  // ─── Multi-Session Tabs & Dual Split View State ───
  const [activeSessionTabId, setActiveSessionTabId] = useState<string>("dashboard");
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("single");
  const [splitLeftTabId, setSplitLeftTabId] = useState<string>("dashboard");
  const [splitRightTabId, setSplitRightTabId] = useState<string>("");
  const [focusedPane, setFocusedPane] = useState<ActivePane>("left");
  const [secondarySessions, setSecondarySessions] = useState<RemoteSession[]>([]);
  const secondaryControllersRef = useRef<Map<string, { sendControl: (p: any) => void; close: () => void }>>(new Map());
  const [pendingTabs, setPendingTabs] = useState<PendingNewSession[]>([]);
  const connectingFromTabRef = useRef<string | null>(null);
  const [primaryFitMode, setPrimaryFitMode] = useState<"contain" | "fill" | "cover">("contain");

  // Custom Modal Dialog State (replaces native browser alerts/confirms)
  const [dialogConfig, setDialogConfig] = useState<CustomDialogConfig | null>(null);
  const [isGuideModalOpen, setIsGuideModalOpen] = useState(() => {
    return localStorage.getItem("synclink_tutorial_seen") !== "true";
  });

  const showDialog = (options: {
    title?: string;
    message: string;
    type?: "info" | "success" | "warning" | "error" | "update";
    confirmText?: string;
    cancelText?: string;
    neutralText?: string;
    onConfirm?: () => void;
    onCancel?: () => void;
    onNeutral?: () => void;
  }) => {
    setDialogConfig({
      isOpen: true,
      title: options.title || (options.type === "error" ? "오류" : options.type === "warning" ? "알림" : options.type === "success" ? "성공" : options.type === "update" ? "업데이트 알림" : "안내"),
      message: options.message,
      type: options.type || "info",
      confirmText: options.confirmText || "확인",
      cancelText: options.cancelText,
      neutralText: options.neutralText,
      onConfirm: options.onConfirm,
      onCancel: options.onCancel,
      onNeutral: options.onNeutral,
    });
  };

  const closeDialog = () => {
    setDialogConfig(null);
  };

  // Global safety net: override window.alert so no browser 'tauri.localhost' popup ever appears
  useEffect(() => {
    window.alert = (msg?: any) => {
      showDialog({
        type: "info",
        title: "안내",
        message: String(msg ?? ""),
      });
    };
  }, []);

  useEffect(() => {
    if (!dialogConfig?.isOpen) return;
    const handleDialogKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (dialogConfig.onCancel) dialogConfig.onCancel();
        closeDialog();
      } else if (e.key === "Enter") {
        if (dialogConfig.onConfirm) dialogConfig.onConfirm();
        closeDialog();
      }
    };
    window.addEventListener("keydown", handleDialogKeyDown);
    return () => window.removeEventListener("keydown", handleDialogKeyDown);
  }, [dialogConfig]);

  // Server & Connectivity
  const [serverUrl, setServerUrl] = useState(() => localStorage.getItem("synclink_server_url") || DEFAULT_SERVER_URL);
  const [showServerUrl, setShowServerUrl] = useState(false);
  const [isServerConnected, setIsServerConnected] = useState(false);
  const [ping, setPing] = useState<number | null>(null);

  // 🤖 SyncLink Multi-Model AI Smart Assistant State (Open-Source Multi-Provider)
  type AiProvider = "gemini" | "openai" | "ollama" | "claude";
  const [aiProvider, setAiProvider] = useState<AiProvider>(() => {
    return (localStorage.getItem("synclink_ai_provider") as AiProvider) || "gemini";
  });
  const [aiApiKey, setAiApiKey] = useState(() => {
    return localStorage.getItem("synclink_ai_api_key") || localStorage.getItem("synclink_gemini_api_key") || "";
  });
  const [aiModel, setAiModel] = useState(() => {
    return localStorage.getItem("synclink_ai_model") || "";
  });
  const [aiEndpoint, setAiEndpoint] = useState(() => {
    return localStorage.getItem("synclink_ai_endpoint") || "";
  });
  const [geminiApiKey, setGeminiApiKey] = useState(() => localStorage.getItem("synclink_gemini_api_key") || "");
  const [isAiPanelOpen, setIsAiPanelOpen] = useState(false);
  const [aiInputText, setAiInputText] = useState("");
  const [aiOutputText, setAiOutputText] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiAction, setAiAction] = useState<"error" | "translate" | "code" | "custom">("error");
  const [aiCustomPrompt, setAiCustomPrompt] = useState("");
  const [aiDetectedType, setAiDetectedType] = useState<"error" | "code" | "text">("text");

  // Host Configuration (Hardware Machine ID + LocalStorage)
  const [myDeviceId, setMyDeviceId] = useState(() => {
    return localStorage.getItem("synclink_device_id") || "100000000";
  });
  const [myPin, setMyPin] = useState(() => localStorage.getItem("synclink_pin") || "1234");
  const [myDeviceName, setMyDeviceName] = useState(() => localStorage.getItem("synclink_devicename") || "");
  const [isHostingActive, setIsHostingActive] = useState(false);
  const [autoHostStandby, setAutoHostStandby] = useState<boolean>(() => localStorage.getItem("synclink_auto_standby") !== "false");
  const [preventSleep, setPreventSleep] = useState<boolean>(() => localStorage.getItem("synclink_prevent_sleep") !== "false");
  const [hostMonitorIndex, setHostMonitorIndex] = useState(0);
  const [hostFps, setHostFps] = useState<number>(30);
  const [hostQuality, setHostQuality] = useState<number>(65);

  // Guest Connection Inputs
  const [targetId, setTargetId] = useState("");
  const [targetPin, setTargetPin] = useState("");
  const [isConnecting, setIsConnecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [saveToBookAfterConnect, setSaveToBookAfterConnect] = useState(true);

  // Address Book & Recent Connections
  const [savedDevices, setSavedDevices] = useState<SavedDevice[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("synclink_saved_devices") || "[]");
    } catch {
      return [];
    }
  });
  const [recentDevices, setRecentDevices] = useState<RecentDevice[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("synclink_recent_devices") || "[]");
    } catch {
      return [];
    }
  });

  // Active Session State
  const [isConnected, setIsConnected] = useState(false);
  const [isHostMode, setIsHostMode] = useState(false);
  const [sessionRoomId, setSessionRoomId] = useState("");
  const [sessionDeviceName, setSessionDeviceName] = useState("");
  const [status, setStatus] = useState("Ready");
  const [sessionFps, setSessionFps] = useState<number>(30);
  const [sessionQuality, setSessionQuality] = useState<number>(65);
  const [sessionMonitor, setSessionMonitor] = useState<number>(0);
  const [autoClipboardSync, setAutoClipboardSync] = useState(true);
  const [copiedNotification, setCopiedNotification] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [permissionGranted, setPermissionGranted] = useState(true);
  const [isBlackScreen, setIsBlackScreen] = useState(false);
  const [isPrivacyCover, setIsPrivacyCover] = useState(false);
  const [showShortcutsMenu, setShowShortcutsMenu] = useState(false);
  const [isAutoStartEnabled, setIsAutoStartEnabled] = useState(false);
  const [remoteHostOS, setRemoteHostOS] = useState<string>("");
  const [isManualMacMode, setIsManualMacMode] = useState<boolean>(() => {
    return localStorage.getItem("synclink_mac_mode") === "true";
  });
  const isMacSession = isManualMacMode || remoteHostOS === "macos" || Boolean(
    sessionDeviceName && /mac|apple|darwin/i.test(sessionDeviceName)
  );

  useEffect(() => {
    localStorage.setItem("synclink_mac_mode", String(isManualMacMode));
  }, [isManualMacMode]);

  // ─── 지능형 지수 백오프 자동 재연결 (Exponential Backoff Auto-Reconnect) State & Refs ───
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimeoutRef = useRef<any>(null);
  const isExplicitDisconnectRef = useRef(false);
  const [reconnectNotice, setReconnectNotice] = useState<string | null>(null);

  // Dark / Light Theme State
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    return (localStorage.getItem("synclink_theme") as "dark" | "light") || "dark";
  });

  // Virtual Remote Cursor State
  const [showVirtualCursor, setShowVirtualCursor] = useState(true);
  const [guestCursor, setGuestCursor] = useState<{ x: number; y: number; visible: boolean; clicking: boolean }>({
    x: 0,
    y: 0,
    visible: false,
    clicking: false,
  });

  // New Device Modal State
  const [showAddModal, setShowAddModal] = useState(false);
  const [newDeviceName, setNewDeviceName] = useState("");
  const [newDeviceId, setNewDeviceId] = useState("");
  const [newDevicePin, setNewDevicePin] = useState("");
  const [newDeviceMemo, setNewDeviceMemo] = useState("");

  // Edit Device State
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [editingDeviceName, setEditingDeviceName] = useState("");

  // Auto-Updater State
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<any>(null);
  const [isInstallingUpdate, setIsInstallingUpdate] = useState(false);

  // SyncLink Flow (Virtual KVM Mode) State
  const [flowMode, setFlowMode] = useState<"screen" | "flow">(() => {
    return (localStorage.getItem("synclink_flow_mode") as "screen" | "flow") || "screen";
  });
  const [flowDirection, setFlowDirection] = useState<"right" | "left" | "top" | "bottom">(() => {
    return (localStorage.getItem("synclink_flow_direction") as any) || "right";
  });
  const [isControllingFlowRemote, setIsControllingFlowRemote] = useState(false);
  const flowChannelRef = useRef<RTCDataChannel | null>(null);
  const controlChannelRef = useRef<RTCDataChannel | null>(null);
  const flowModeRef = useRef<"screen" | "flow">(flowMode);
  useEffect(() => {
    flowModeRef.current = flowMode;
  }, [flowMode]);

  // Floating Toolbar Position & Minimize State
  type ToolbarPosition = "top-center" | "top-left" | "top-right" | "bottom-center";
  const [toolbarPosition, setToolbarPosition] = useState<ToolbarPosition>(() => {
    return (localStorage.getItem("synclink_toolbar_pos") as ToolbarPosition) || "top-center";
  });
  const [isToolbarMinimized, setIsToolbarMinimized] = useState<boolean>(() => {
    return localStorage.getItem("synclink_toolbar_minimized") === "true";
  });
  const [showPosMenu, setShowPosMenu] = useState(false);

  useEffect(() => {
    localStorage.setItem("synclink_toolbar_pos", toolbarPosition);
  }, [toolbarPosition]);

  useEffect(() => {
    localStorage.setItem("synclink_toolbar_minimized", String(isToolbarMinimized));
  }, [isToolbarMinimized]);

  // Multi-window State & Handlers (Up to 3 concurrent windows)
  const [windowLabel, setWindowLabel] = useState<string>(() => {
    try {
      const win = getCurrentWebviewWindow();
      return win?.label || "main";
    } catch {
      return "main";
    }
  });
  const isMainWindow = windowLabel === "main";

  useEffect(() => {
    try {
      const win = getCurrentWebviewWindow();
      if (win && win.label) {
        setWindowLabel(win.label);
        if (win.label !== "main") {
          win.setTitle("SyncLink (새 세션 창)").catch(() => {});
          // 서브 창은 항상 원격 접속(Connect) 탭으로 고정
          setActiveTab("connect");
        }
      }
    } catch (e) {
      console.warn("Failed to retrieve current window label:", e);
    }
  }, []);

  // 새 세션 연결 요청 (독립된 새 세션 탭 생성 및 활성화)
  const handleNewConnectionRequest = () => {
    const newTabId = `new_session_${Date.now()}`;
    const newPendingTab: PendingNewSession = {
      id: newTabId,
      title: "새 세션",
      mode: "screen",
    };
    setPendingTabs((prev) => [...prev, newPendingTab]);
    setActiveSessionTabId(newTabId);
    if (layoutMode === "split") {
      if (focusedPane === "right") {
        setSplitRightTabId(newTabId);
      } else {
        setSplitLeftTabId(newTabId);
      }
    }
  };

  // Global Shortcut for Opening a New Session Tab (Ctrl+T, Ctrl+Shift+N or Cmd+Shift+N)
  useEffect(() => {
    const handleNewTabShortcut = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      const isCtrlOrCmd = e.ctrlKey || e.metaKey;
      if (isCtrlOrCmd && ((e.key === "t" || e.key === "T") || (e.shiftKey && (e.key === "N" || e.key === "n")))) {
        e.preventDefault();
        handleNewConnectionRequest();
      }
    };
    window.addEventListener("keydown", handleNewTabShortcut);
    return () => window.removeEventListener("keydown", handleNewTabShortcut);
  }, []);

  // ─── AI Smart Clipboard Assistant Logic ───
  const detectContentType = (text: string): "error" | "code" | "text" => {
    const lower = text.toLowerCase();
    const errorKeywords = [
      "error", "exception", "failed", "traceback", "fatal", "errno", "uncaught",
      "panic:", "syntaxerror", "typeerror", "referenceerror", "command not found", "cannot find module"
    ];
    if (errorKeywords.some((kw) => lower.includes(kw))) return "error";

    const codeIndicators = [
      "function ", "def ", "const ", "let ", "import ", "export ", "class ",
      "return ", "if (", "fn ", "pub ", "struct ", "impl ", "<?php", "#include"
    ];
    if (codeIndicators.some((kw) => text.includes(kw)) || (text.includes("{") && text.includes("}")) || (text.includes("(") && text.includes(");"))) {
      return "code";
    }

    return "text";
  };

  const openAiAssistant = async (textOverride?: string, actionOverride?: "error" | "translate" | "code" | "custom") => {
    let text = textOverride;
    if (!text) {
      try {
        text = await invoke<string>("get_clipboard_text");
      } catch {
        text = "";
      }
    }
    const targetText = text || "";
    setAiInputText(targetText);
    setAiOutputText("");
    setAiError("");

    const detected = detectContentType(targetText);
    setAiDetectedType(detected);

    if (actionOverride) {
      setAiAction(actionOverride);
    } else {
      if (detected === "error") setAiAction("error");
      else if (detected === "code") setAiAction("code");
      else setAiAction("translate");
    }

    setIsAiPanelOpen(true);
  };

  const handleRunAi = async (actionToRun?: "error" | "translate" | "code" | "custom", customPromptOverride?: string) => {
    const act = actionToRun || aiAction;
    const promptText = aiInputText.trim();
    if (!promptText) {
      setAiError("분석할 클립보드 텍스트가 비어 있습니다.");
      return;
    }

    const currentKey = (aiApiKey || geminiApiKey).trim();
    if (aiProvider !== "ollama" && !currentKey) {
      setAiError(`${aiProvider === "gemini" ? "Google Gemini" : aiProvider === "openai" ? "OpenAI" : "Claude"} API 키가 설정되지 않았습니다. [설정] 탭에서 API 키를 등록해주세요.`);
      return;
    }

    setAiLoading(true);
    setAiError("");
    setAiOutputText("");

    let systemPrompt = "";
    if (act === "error") {
      systemPrompt = "당신은 최고 실력의 시니어 개발자입니다. 다음 터미널/콘솔 오류 로그를 분석하여, 1) 오류의 근본 원인을 1~2문장으로 알기 쉽게 짚고, 2) 터미널이나 에디터에서 바로 복사해 실행/적용할 수 있는 해결 명령어 또는 수정 코드를 명쾌하게 제시하세요.";
    } else if (act === "translate") {
      systemPrompt = "당신은 전문 테크 번역가입니다. 다음 텍스트를 자연스럽고 읽기 쉬운 한국어로 번역하고, 중요한 핵심 요약 2~3줄을 함께 덧붙여주세요.";
    } else if (act === "code") {
      systemPrompt = "당신은 노련한 소프트웨어 아키텍트입니다. 다음 코드의 핵심 기능과 동작 방식을 간결하게 설명하고, 잠재적인 버그나 성능 개선점이 있다면 개선된 코드 스니펫과 함께 제시하세요.";
    } else {
      systemPrompt = customPromptOverride || aiCustomPrompt || "다음 텍스트를 분석하고 유용한 인사이트를 제공해주세요.";
    }

    try {
      let outputText = "";

      if (aiProvider === "gemini") {
        const modelName = aiModel.trim() || "gemini-1.5-flash";
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(currentKey)}`;
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [{ text: `${systemPrompt}\n\n[대상 텍스트]:\n\`\`\`\n${promptText}\n\`\`\`` }],
              },
            ],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 1024,
            },
          }),
        });
        if (!response.ok) {
          const errJson = await response.json().catch(() => ({}));
          throw new Error(errJson?.error?.message || `Gemini 요청 실패 (HTTP ${response.status})`);
        }
        const resData = await response.json();
        outputText = resData?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      } else if (aiProvider === "openai") {
        const base = (aiEndpoint.trim() || "https://api.openai.com/v1").replace(/\/+$/, "");
        const modelName = aiModel.trim() || "gpt-4o-mini";
        const response = await fetch(`${base}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${currentKey}`,
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: `[대상 텍스트]:\n\`\`\`\n${promptText}\n\`\`\`` },
            ],
            temperature: 0.2,
            max_tokens: 1024,
          }),
        });
        if (!response.ok) {
          const errJson = await response.json().catch(() => ({}));
          throw new Error(errJson?.error?.message || `OpenAI 호환 API 요청 실패 (HTTP ${response.status})`);
        }
        const resData = await response.json();
        outputText = resData?.choices?.[0]?.message?.content || "";
      } else if (aiProvider === "ollama") {
        const base = (aiEndpoint.trim() || "http://localhost:11434").replace(/\/+$/, "");
        const modelName = aiModel.trim() || "llama3.2";
        const response = await fetch(`${base}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: `[대상 텍스트]:\n\`\`\`\n${promptText}\n\`\`\`` },
            ],
            stream: false,
          }),
        });
        if (!response.ok) {
          throw new Error(`Ollama 연결 실패 (HTTP ${response.status}). Ollama가 로컬에서 실행 중인지 확인하세요.`);
        }
        const resData = await response.json();
        outputText = resData?.message?.content || "";
      } else if (aiProvider === "claude") {
        const modelName = aiModel.trim() || "claude-3-5-haiku-20241022";
        const response = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": currentKey,
            "anthropic-version": "2023-06-01",
            "dangerously-allow-browser": "true",
          },
          body: JSON.stringify({
            model: modelName,
            max_tokens: 1024,
            system: systemPrompt,
            messages: [
              { role: "user", content: `[대상 텍스트]:\n\`\`\`\n${promptText}\n\`\`\`` },
            ],
          }),
        });
        if (!response.ok) {
          const errJson = await response.json().catch(() => ({}));
          throw new Error(errJson?.error?.message || `Claude 요청 실패 (HTTP ${response.status})`);
        }
        const resData = await response.json();
        outputText = resData?.content?.[0]?.text || "";
      }

      if (!outputText) throw new Error("AI가 유효한 답변을 생성하지 못했습니다.");
      setAiOutputText(outputText);
    } catch (err: any) {
      console.error("AI API Error:", err);
      setAiError(err?.message || "AI 분석 중 오류가 발생했습니다.");
    } finally {
      setAiLoading(false);
    }
  };

  const handleCopyAiResult = async () => {
    if (!aiOutputText) return;
    try {
      await navigator.clipboard.writeText(aiOutputText);
      await invoke("set_clipboard_text", { text: aiOutputText });
      showDialog({
        type: "success",
        title: "복사 완료",
        message: "AI 분석 결과가 클립보드에 복사되었습니다! 상대 PC나 원하는 곳에 바로 붙여넣기(Ctrl+V)하세요.",
      });
    } catch (err) {
      console.warn("Failed to copy AI result:", err);
    }
  };

  // Global Shortcut for AI Assistant (Ctrl+Space, Cmd+K, or Ctrl+Shift+A)
  useEffect(() => {
    const handleAiShortcut = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);

      if (
        (e.ctrlKey || e.metaKey) &&
        (e.code === "Space" || (!isInput && (e.key === "k" || e.key === "K")) || (e.shiftKey && (e.key === "a" || e.key === "A")))
      ) {
        e.preventDefault();
        openAiAssistant();
      }
    };
    window.addEventListener("keydown", handleAiShortcut);
    return () => window.removeEventListener("keydown", handleAiShortcut);
  }, []);

  // Power Management: Prevent system sleep when enabled and hosting or auto standby is active
  useEffect(() => {
    localStorage.setItem("synclink_prevent_sleep", preventSleep ? "true" : "false");
    if (isMainWindow) {
      const shouldPrevent = preventSleep && (isHostingActive || autoHostStandby);
      invoke("prevent_system_sleep", { enabled: shouldPrevent }).catch(() => {});
    }
  }, [preventSleep, isHostingActive, autoHostStandby, isMainWindow]);

  const [availableMonitors, setAvailableMonitors] = useState<any[]>([]);
  const [remoteMediaStream, setRemoteMediaStream] = useState<MediaStream | null>(null);

  const handleSetFlowMode = (m: "screen" | "flow") => {
    setFlowMode(m);
    localStorage.setItem("synclink_flow_mode", m);
  };

  const handleSetFlowDirection = (d: "right" | "left" | "top" | "bottom") => {
    setFlowDirection(d);
    localStorage.setItem("synclink_flow_direction", d);
  };

  // Server Connection Test State
  const [serverTestResult, setServerTestResult] = useState<{
    status: "idle" | "testing" | "success" | "error";
    message: string;
    latency?: number;
    details?: string;
  }>({ status: "idle", message: "" });

  const handleTestServerConnection = async (targetUrl?: string) => {
    const rawTarget = targetUrl !== undefined ? targetUrl : serverUrl;
    const cleanUrl = normalizeServerUrl(rawTarget);

    if (!cleanUrl) {
      setServerTestResult({
        status: "error",
        message: "서버 주소가 입력되지 않았어요.",
        details: "서버 주소(예: http://192.168.0.x:5963)를 먼저 입력해주세요."
      });
      return;
    }

    // localhost 검사 (macOS/타 기기 접속 시 자주 발생하는 실수 경고)
    const isLocalhost = cleanUrl.includes("localhost") || cleanUrl.includes("127.0.0.1");

    setServerTestResult({
      status: "testing",
      message: `서버(${cleanUrl})로 연결 테스트 진행 중...`
    });

    const startTime = Date.now();

    // 1단계: HTTP Health Check (/health) 테스트 (빠른 응답 및 진단)
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${cleanUrl}/health`, {
        method: "GET",
        signal: controller.signal,
        headers: { "Accept": "application/json" }
      }).catch((err) => {
        throw err;
      });
      clearTimeout(timeoutId);

      if (res && res.ok) {
        const latency = Date.now() - startTime;
        let data: any = {};
        try {
          data = await res.json();
        } catch {}
        setServerTestResult({
          status: "success",
          message: `시그널링 서버 연결 성공! (지연시간: ${latency}ms)`,
          latency,
          details: `서버 버전: ${data.version || "1.0.8"} | 온라인 호스트 방: ${data.roomsOnline ?? 0}개`
        });
        return;
      }
    } catch (httpErr) {
      console.warn("HTTP Health check failed, falling back to Socket.io handshake:", httpErr);
    }

    // 2단계: Socket.io 직접 핸드셰이크 테스트
    try {
      const testSocket = io(cleanUrl, {
        transports: ["websocket", "polling"],
        timeout: 5000,
        reconnection: false,
        autoConnect: true,
      });

      const socketResult = await new Promise<{ success: boolean; latency: number; error?: string }>((resolve) => {
        const timeout = setTimeout(() => {
          testSocket.disconnect();
          resolve({ success: false, latency: 0, error: "연결 시간 초과 (Timeout 5초)" });
        }, 5000);

        testSocket.on("connect", () => {
          clearTimeout(timeout);
          const latency = Date.now() - startTime;
          testSocket.disconnect();
          resolve({ success: true, latency });
        });

        testSocket.on("connect_error", (err) => {
          clearTimeout(timeout);
          testSocket.disconnect();
          resolve({ success: false, latency: 0, error: err.message });
        });
      });

      if (socketResult.success) {
        setServerTestResult({
          status: "success",
          message: `시그널링 서버 연결 성공! (지연시간: ${socketResult.latency}ms)`,
          latency: socketResult.latency,
          details: "Socket.io 웹소켓 핸드셰이크가 정상적으로 완료되었습니다."
        });
      } else {
        let nativeCheckMsg = "";
        try {
          const tcpResult = await invoke<string>("test_server_connectivity", { url: cleanUrl });
          nativeCheckMsg = ` (OS 소켓 진단: ${tcpResult})`;
        } catch (tcpErr: any) {
          nativeCheckMsg = ` (OS 소켓 진단: ${tcpErr})`;
        }

        let helpGuide = "서버가 켜져 있는지 확인해주세요.";
        if (isLocalhost) {
          helpGuide = "현재 주소가 'localhost'로 설정되어 있습니다! 다른 기기(Mac/다른 PC)에서 접속할 때는 서버가 실행 중인 PC의 '실제 로컬 IP(예: 192.168.0.x:5963)'나 공인 IP를 입력해야 합니다.";
        } else {
          helpGuide = `서버 PC 방화벽(5963 포트) 및 Mac 로컬 네트워크 접근 권한을 확인해주세요.${nativeCheckMsg}`;
        }

        setServerTestResult({
          status: "error",
          message: `서버 연결 실패: ${socketResult.error}`,
          details: helpGuide
        });
      }
    } catch (err: any) {
      let nativeCheckMsg = "";
      try {
        const tcpResult = await invoke<string>("test_server_connectivity", { url: cleanUrl });
        nativeCheckMsg = ` (OS 소켓 진단: ${tcpResult})`;
      } catch (tcpErr: any) {
        nativeCheckMsg = ` (OS 소켓 진단: ${tcpErr})`;
      }

      setServerTestResult({
        status: "error",
        message: `연결 시도 중 에러 발생: ${err.message || err}`,
        details: isLocalhost
          ? "다른 PC/Mac에서는 localhost 대신 서버 PC의 실제 IP를 입력하세요."
          : `IP 주소와 포트(5963), macOS 로컬 네트워크 설정을 확인해주세요.${nativeCheckMsg}`
      });
    }
  };

  const handleCheckForUpdate = async (manual = false) => {
    try {
      setIsCheckingUpdate(true);

      let foundUpdateInfo: {
        version: string;
        body?: string;
        downloadUrl?: string;
        nativeUpdate?: any;
      } | null = null;

      // 1. Try Tauri native updater plugin
      try {
        const updaterMod = await import("@tauri-apps/plugin-updater");
        const nativeUpdate = await updaterMod.check();
        if (nativeUpdate && nativeUpdate.version) {
          foundUpdateInfo = {
            version: nativeUpdate.version,
            body: nativeUpdate.body,
            nativeUpdate,
          };
        }
      } catch (nativeErr) {
        console.log("Tauri updater check info (falling back to GitHub Releases API):", nativeErr);
      }

      // 2. Fallback to GitHub Releases API (ensures it works even if latest.json is not present)
      if (!foundUpdateInfo) {
        try {
          const res = await fetch("https://api.github.com/repos/JungHyunY/synclink/releases/latest");
          if (res.ok) {
            const data = await res.json();
            const latestTag = (data.tag_name || "").trim();
            const isNewer = compareVersions(latestTag, CURRENT_VERSION) > 0;
            if (isNewer) {
              const isMac = navigator.userAgent.toLowerCase().includes("mac");
              const targetAsset = data.assets?.find((a: any) =>
                isMac
                  ? a.name.endsWith(".dmg") || a.name.endsWith(".app.tar.gz")
                  : a.name.endsWith("-setup.exe") || a.name.endsWith(".exe") || a.name.endsWith(".msi")
              );
              foundUpdateInfo = {
                version: latestTag.replace(/^v/, ""),
                body: data.body || "최신 기능 개선 및 안정성 향상이 포함되어 있습니다.",
                downloadUrl: targetAsset?.browser_download_url || data.html_url,
              };
            }
          }
        } catch (apiErr) {
          console.warn("GitHub API release check error:", apiErr);
        }
      }

      setIsCheckingUpdate(false);

      if (foundUpdateInfo) {
        setAvailableUpdate(foundUpdateInfo);
        showDialog({
          type: "update",
          title: `새 버전 SyncLink v${foundUpdateInfo.version} 출시!`,
          message: `새로운 버전이 배포되었습니다.\n\n${foundUpdateInfo.body || ""}`,
          confirmText: "지금 업데이트",
          cancelText: "나중에",
          onConfirm: () => {
            if (foundUpdateInfo?.nativeUpdate) {
              handleInstallNativeUpdate(foundUpdateInfo.nativeUpdate);
            } else if (foundUpdateInfo?.downloadUrl) {
              openUrl(foundUpdateInfo.downloadUrl).catch(() => {
                window.open(foundUpdateInfo!.downloadUrl, "_blank");
              });
            }
          },
        });
      } else if (manual) {
        showDialog({
          type: "success",
          title: "최신 버전 사용 중",
          message: `현재 최신 버전(v${CURRENT_VERSION})을 사용하고 있어요!\n새로운 업데이트가 없습니다.`,
          confirmText: "확인",
        });
      }
    } catch (err: any) {
      setIsCheckingUpdate(false);
      if (manual) {
        showDialog({
          type: "warning",
          title: "업데이트 확인 안내",
          message: "업데이트 서버(GitHub)에 연결할 수 없거나 요청 한도를 초과했습니다.\n잠시 후 다시 시도해 주세요.",
          confirmText: "확인",
        });
      }
    }
  };

  const handleInstallNativeUpdate = async (nativeUpdate: any) => {
    try {
      setIsInstallingUpdate(true);
      showDialog({
        type: "update",
        title: "업데이트 다운로드 중",
        message: "백그라운드에서 최신 버전을 다운로드하여 설치하고 있습니다...\n잠시만 기다려 주세요.",
      });
      await nativeUpdate.downloadAndInstall();
      showDialog({
        type: "success",
        title: "업데이트 완료",
        message: "최신 버전 다운로드 및 설치가 완료되었습니다!\n확인을 누르면 앱이 새 버전으로 자동 재실행됩니다.",
        confirmText: "지금 재시작",
        onConfirm: async () => {
          try {
            await invoke("restart_app");
          } catch {
            window.location.reload();
          }
        },
      });
    } catch (err: any) {
      showDialog({
        type: "error",
        title: "업데이트 설치 실패",
        message: "업데이트 설치 중 오류가 발생했습니다: " + (err?.message || err),
        confirmText: "확인",
      });
    } finally {
      setIsInstallingUpdate(false);
    }
  };

  const handleInstallUpdate = () => {
    if (!availableUpdate) return;
    if (availableUpdate.nativeUpdate) {
      handleInstallNativeUpdate(availableUpdate.nativeUpdate);
    } else if (availableUpdate.downloadUrl) {
      openUrl(availableUpdate.downloadUrl).catch(() => {
        window.open(availableUpdate.downloadUrl, "_blank");
      });
    }
  };

  // Refs
  const socketRef = useRef<Socket | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement>(null);
  const isHostRef = useRef(false);
  const connectedGuestIdRef = useRef<string | null>(null);
  const isScreenCapturingRef = useRef(false);
  const autoHostStandbyRef = useRef(autoHostStandby);
  const candidateQueue = useRef<RTCIceCandidate[]>([]);
  const activeMonitorRef = useRef(0);
  const lastClipboardTextRef = useRef("");
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const activeKeysRef = useRef<Set<string>>(new Set());
  const isConnectedRef = useRef(false);
  const isHostingActiveRef = useRef(false);

  useEffect(() => {
    isConnectedRef.current = isConnected;
  }, [isConnected]);

  useEffect(() => {
    isHostingActiveRef.current = isHostingActive;
  }, [isHostingActive]);

  useEffect(() => {
    autoHostStandbyRef.current = autoHostStandby;
    localStorage.setItem("synclink_auto_standby", autoHostStandby ? "true" : "false");
  }, [autoHostStandby]);

  // 원격 연결 중 및 평상시 앱 닫기 확인 (Confirm Tray vs Exit on Window Close)
  useEffect(() => {
    let unlistenClose: (() => void) | undefined;
    const setupCloseProtection = async () => {
      try {
        const appWindow = getCurrentWebviewWindow();
        unlistenClose = await appWindow.onCloseRequested(async (event) => {
          // 항상 기본 창 닫기를 가로채서 사용자 선택 모달 표시
          event.preventDefault();

          // UI 스레드 블로킹 방지: 즉시 네이티브 윈도우 이벤트에 응답하고 모달을 비동기 렌더링
          setTimeout(() => {
            // 1. 원격 제어 세션이 진행 중인 경우 (게스트 또는 호스트 접속 중)
            if (isConnectedRef.current || isScreenCapturingRef.current) {
              showDialog({
                type: "warning",
                title: "원격 제어 세션 진행 중",
                message:
                  "현재 원격 접속이 활성화되어 있습니다.\n\n창을 닫으면 원격 제어가 즉시 끊어집니다. 어떻게 진행하시겠습니까?",
                cancelText: "취소 (연결 유지)",
                neutralText: "연결 끊고 완전 종료",
                confirmText: "연결 끊고 트레이로 최소화",
                onConfirm: async () => {
                  endSession();
                  setTimeout(async () => {
                    try {
                      await invoke("hide_to_tray");
                    } catch {
                      try {
                        await appWindow.hide();
                      } catch {
                        await appWindow.destroy();
                      }
                    }
                  }, 100);
                },
                onNeutral: async () => {
                  endSession();
                  setTimeout(async () => {
                    try {
                      await invoke("exit_app");
                    } catch {
                      await appWindow.destroy().catch(() => {});
                    }
                  }, 100);
                },
              });
              return;
            }

            // 2. 일반 대기 상태: 트레이로 최소화할지, 완전 종료할지 확인
            showDialog({
              type: "info",
              title: "SyncLink 닫기",
              message:
                "창을 닫으려고 합니다. 백그라운드(시스템 트레이)로 최소화하여 무인 원격 접속 대기 상태를 유지하시겠습니까, 아니면 프로그램을 완전히 종료하시겠습니까?",
              cancelText: "취소",
              neutralText: "완전 종료",
              confirmText: "트레이로 최소화",
              onConfirm: async () => {
                try {
                  await invoke("hide_to_tray");
                } catch {
                  await appWindow.hide().catch(() => {});
                }
              },
              onNeutral: async () => {
                try {
                  await invoke("exit_app");
                } catch {
                  await appWindow.destroy().catch(() => {});
                }
              },
            });
          }, 0);
        });
      } catch (err) {
        console.warn("Failed to register onCloseRequested handler:", err);
      }
    };

    setupCloseProtection();

    return () => {
      if (unlistenClose) unlistenClose();
    };
  }, [isMainWindow]);

  // 원격 세션 중 실수로 단축키(Alt+F4, Cmd+W 등)로 창 닫기 방어
  useEffect(() => {
    const handleAccidentalCloseShortcuts = (e: KeyboardEvent) => {
      if (isConnectedRef.current) {
        if ((e.altKey && e.key === "F4") || ((e.metaKey || e.ctrlKey) && (e.key === "w" || e.key === "W"))) {
          e.preventDefault();
          showDialog({
            type: "warning",
            title: "원격 접속 진행 중",
            message: "원격 제어 중에는 단축키로 앱을 바로 종료할 수 없습니다.\n종료를 원하시면 세션 툴바의 [종료] 버튼을 이용해 주세요.",
            confirmText: "확인",
          });
        }
      }
    };
    window.addEventListener("keydown", handleAccidentalCloseShortcuts);
    return () => window.removeEventListener("keydown", handleAccidentalCloseShortcuts);
  }, []);

  // Sync state to LocalStorage
  useEffect(() => {
    localStorage.setItem("synclink_server_url", serverUrl);
  }, [serverUrl]);

  useEffect(() => {
    localStorage.setItem("synclink_pin", myPin);
  }, [myPin]);

  useEffect(() => {
    localStorage.setItem("synclink_devicename", myDeviceName);
  }, [myDeviceName]);

  useEffect(() => {
    localStorage.setItem("synclink_saved_devices", JSON.stringify(savedDevices));
  }, [savedDevices]);

  useEffect(() => {
    localStorage.setItem("synclink_recent_devices", JSON.stringify(recentDevices));
  }, [recentDevices]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("synclink_theme", theme);
  }, [theme]);

  // Check OS permissions & Fetch Hardware Machine ID on launch
  useEffect(() => {
    const init = async () => {
      try {
        const granted = await invoke<boolean>("check_permissions");
        setPermissionGranted(granted);
      } catch (err) {
        console.error("Permission check error:", err);
      }

      try {
        const hardwareId = await invoke<string>("get_machine_id");
        if (hardwareId) {
          setMyDeviceId(hardwareId);
          localStorage.setItem("synclink_device_id", hardwareId);
        }
      } catch (err) {
        console.warn("Hardware ID fallback:", err);
        if (!localStorage.getItem("synclink_device_id")) {
          const generated = generateRandomDeviceId();
          setMyDeviceId(generated);
          localStorage.setItem("synclink_device_id", generated);
        }
      }

      // Fetch actual OS computer name
      try {
        const osDeviceName = await invoke<string>("get_device_name");
        const currentSaved = localStorage.getItem("synclink_devicename");
        if (osDeviceName && (!currentSaved || currentSaved === "My Workstation" || currentSaved.trim() === "")) {
          setMyDeviceName(osDeviceName);
          localStorage.setItem("synclink_devicename", osDeviceName);
        }
      } catch (err) {
        console.warn("Device name fetch error:", err);
      }

      // Check OS Autostart (Launch at startup) status
      try {
        const autostart = await invoke<boolean>("get_autostart_status");
        setIsAutoStartEnabled(autostart);
      } catch (err) {
        console.warn("Autostart status fetch error:", err);
      }

      // Fetch Display Monitors for KVM Flow calculation
      try {
        const monList = await invoke<any[]>("get_monitors");
        if (monList && monList.length > 0) {
          setAvailableMonitors(monList);
        }
      } catch (err) {
        console.warn("Monitors fetch error:", err);
      }
    };
    init();
    // macOS 환경에서 권한이 아직 승인되지 않았을 때만 선별 폴링 (Windows IPC 불필요 호출 및 UI 프리징 원천 방지)
    let interval: any = null;
    if (navigator.userAgent.includes("Mac") || /mac|darwin/i.test(navigator.platform || "")) {
      interval = setInterval(async () => {
        try {
          const granted = await invoke<boolean>("check_permissions");
          setPermissionGranted(granted);
          if (granted && interval) {
            clearInterval(interval);
            interval = null;
          }
        } catch {}
      }, 4000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, []);

  const handleToggleAutoStart = async (enabled: boolean) => {
    try {
      const res = await invoke<boolean>("set_autostart_status", { enabled });
      setIsAutoStartEnabled(res);
    } catch (err: any) {
      console.error("Failed to toggle autostart:", err);
      showDialog({
        type: "error",
        title: "자동 실행 설정 실패",
        message: "자동 실행 설정 중 오류가 발생했습니다: " + (err?.message || err),
      });
    }
  };

  // Handle Guest Disconnection (For Host: release capture and maintain standby)
  const handleHostGuestDisconnected = async () => {
    console.log("👋 Guest disconnected (cleaning up WebRTC & screen capture)");
    connectedGuestIdRef.current = null;
    peerRef.current?.close();
    peerRef.current = null;
    controlChannelRef.current?.close();
    controlChannelRef.current = null;
    flowChannelRef.current?.close();
    flowChannelRef.current = null;
    setIsConnected(false);
    setIsPrivacyCover(false);
    invoke("set_privacy_mode", { enabled: false }).catch(() => {});
    invoke("restore_host_window").catch(() => {});

    // Stop screen capture to conserve CPU/GPU
    if (isScreenCapturingRef.current) {
      await invoke("stop_screen_capture").catch(() => {});
      isScreenCapturingRef.current = false;
      setIsHostingActive(false);
    }

    if (autoHostStandbyRef.current) {
      isHostRef.current = true;
      setIsHostMode(false);
      setStatus("Standby");
    } else {
      isHostRef.current = false;
      setIsHostMode(false);
      setStatus("Ready");
    }
  };

  // Unified Remote Control Event Executor (Host side: executes OS input from DataChannel or WebSocket)
  const executeControlEvent = async (payload: any) => {
    // 오직 메인 창만 원격 입력(키보드/마우스)을 OS에 실행 (서브 창이 열려 있어도 중복 입력 원천 차단)
    if (!isMainWindow) return;
    if (isHostRef.current) {
      try {
        if (payload.type === "mousemove") {
          if (payload.monitorIndex !== undefined && payload.monitorIndex !== activeMonitorRef.current) {
            activeMonitorRef.current = payload.monitorIndex;
            setHostMonitorIndex(payload.monitorIndex);
            await invoke("start_screen_capture", {
              monitorIndex: payload.monitorIndex,
              fps: hostFps,
              quality: hostQuality,
            });
          }
          await invoke("remote_mouse_move", {
            x: payload.x,
            y: payload.y,
            monitorIndex: activeMonitorRef.current,
          });
        } else if (payload.type === "click") {
          await invoke("remote_mouse_click", {
            button: payload.button || "left",
            x: payload.x,
            y: payload.y,
            monitorIndex: activeMonitorRef.current,
          });
        } else if (payload.type === "mousedown") {
          await invoke("remote_mouse_down", {
            button: payload.button || "left",
            x: payload.x,
            y: payload.y,
            monitorIndex: activeMonitorRef.current,
          });
        } else if (payload.type === "mouseup") {
          await invoke("remote_mouse_up", {
            button: payload.button || "left",
            x: payload.x,
            y: payload.y,
            monitorIndex: activeMonitorRef.current,
          });
        } else if (payload.type === "keydown" || payload.type === "keyup") {
          const state = payload.type === "keydown" ? "down" : "up";
          await invoke("remote_keyboard_event", {
            state,
            key: payload.key,
            code: payload.code || null,
            clientOs: payload.clientOS || null,
          });
        } else if (payload.type === "shortcut") {
          await invoke("remote_shortcut", { keys: payload.keys });
        } else if (payload.type === "clipboard-sync") {
          if (payload.text && payload.text !== lastClipboardTextRef.current) {
            lastClipboardTextRef.current = payload.text;
            try {
              await invoke("set_clipboard_text", { text: payload.text });
              console.log("📋 Clipboard synced successfully from remote");
            } catch (err) {
              console.error("Failed to set clipboard:", err);
            }
          }
        } else if (payload.type === "switch-monitor") {
          activeMonitorRef.current = payload.monitorIndex;
          setHostMonitorIndex(payload.monitorIndex);
          await invoke("start_screen_capture", {
            monitorIndex: payload.monitorIndex,
            fps: hostFps,
            quality: hostQuality,
          });
        } else if (payload.type === "wheel") {
          const deltaY = Math.round(payload.deltaY || 0);
          await invoke("remote_mouse_wheel", { deltaY });
        } else if (payload.type === "toggle-blackscreen") {
          setIsPrivacyCover(payload.enabled);
          invoke("set_privacy_mode", { enabled: payload.enabled }).catch(() => {});
        }
      } catch (err) {
        console.error("Control handler error:", err);
      }
    }
  };

  // Setup WebRTC Remote Control DataChannel (Ultra-low latency direct P2P for mouse/keyboard)
  const setupControlChannel = (channel: RTCDataChannel) => {
    controlChannelRef.current = channel;
    channel.onopen = () => {
      console.log("⚡ WebRTC DataChannel (Control) opened successfully!");
    };
    channel.onclose = () => {
      console.log("⚡ WebRTC DataChannel (Control) closed");
      if (controlChannelRef.current === channel) {
        controlChannelRef.current = null;
      }
    };
    channel.onerror = (err) => {
      console.error("Control DataChannel error:", err);
    };
    channel.onmessage = async (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === "clipboard-sync") {
          if (payload.text && payload.text !== lastClipboardTextRef.current) {
            lastClipboardTextRef.current = payload.text;
            try {
              await invoke("set_clipboard_text", { text: payload.text });
              console.log("📋 Clipboard synced via DataChannel successfully");
            } catch (err) {
              console.error("Failed to set clipboard via DataChannel:", err);
            }
          }
          return;
        }
        executeControlEvent(payload);
      } catch (err) {
        console.error("Control channel message parse error:", err);
      }
    };
  };

  // Setup WebRTC Flow DataChannel
  const setupFlowChannel = (channel: RTCDataChannel) => {
    flowChannelRef.current = channel;
    channel.onopen = () => {
      console.log("🌊 WebRTC DataChannel (Flow) opened successfully!");
    };
    channel.onclose = () => {
      console.log("🌊 WebRTC DataChannel (Flow) closed");
      setIsControllingFlowRemote(false);
    };
    channel.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        handleRemoteFlowMessage(data);
      } catch (err) {
        console.error("Flow channel message parse error:", err);
      }
    };
  };

  const handleRemoteFlowMessage = (data: any) => {
    try {
      if (data.type === "enter") {
        const sw = availableMonitors[0]?.width || 1920;
        const sh = availableMonitors[0]?.height || 1080;
        let x = sw / 2;
        let y = (data.normY || 0.5) * sh;
        if (data.direction === "right") { // Local moved right, remote enters left
          x = 10;
        } else if (data.direction === "left") { // Local moved left, remote enters right
          x = sw - 10;
        } else if (data.direction === "top") { // Local moved up, remote enters bottom
          x = (data.normX || 0.5) * sw;
          y = sh - 10;
        } else if (data.direction === "bottom") { // Local moved down, remote enters top
          x = (data.normX || 0.5) * sw;
          y = 10;
        }
        invoke("remote_mouse_move", { x: x / sw, y: y / sh, monitorIndex: 0 }).catch(() => {});
      } else if (data.type === "delta") {
        invoke("remote_mouse_move_relative", { dx: data.dx, dy: data.dy }).catch(() => {});
      } else if (data.type === "button") {
        if (data.state === "down") {
          invoke("remote_mouse_down", { button: data.button }).catch(() => {});
        } else {
          invoke("remote_mouse_up", { button: data.button }).catch(() => {});
        }
      } else if (data.type === "wheel") {
        invoke("remote_mouse_wheel", { deltaY: Math.round(data.deltaY || 0) }).catch(() => {});
      } else if (data.type === "key") {
        invoke("remote_keyboard_event", { state: data.state, key: data.key }).catch(() => {});
      } else if (data.type === "exit") {
        // Remote released control
      }
    } catch (err) {
      console.error("Error executing remote flow input:", err);
    }
  };

  // WebRTC Peer Connection Factory
  const createPeerConnection = (targetId: string) => {
    const peer = new RTCPeerConnection(ICE_SERVERS);

    // Setup DataChannels (Flow mode & Remote Control mode)
    const flowChannel = peer.createDataChannel("synclink-flow", { ordered: false, maxRetransmits: 0 });
    setupFlowChannel(flowChannel);

    const ctrlChannel = peer.createDataChannel("synclink-control", { ordered: true });
    setupControlChannel(ctrlChannel);

    peer.ondatachannel = (e) => {
      if (e.channel.label === "synclink-flow") {
        setupFlowChannel(e.channel);
      } else if (e.channel.label === "synclink-control") {
        setupControlChannel(e.channel);
      }
    };

    // Note: Answerer (guest) automatically gets matching receiver transceiver on setRemoteDescription(offer).
    // Pre-adding a local transceiver before setRemoteDescription causes transceiver direction mismatch in Chromium.

    peer.onicecandidate = (e) => {
      if (e.candidate) {
        socketRef.current?.emit("ice-candidate", { target: targetId, candidate: e.candidate });
      }
    };
    peer.ontrack = (e) => {
      console.log("🎥 Video track received from host!", e.streams[0]);
      setStatus("Connected");
      const stream = e.streams[0];
      remoteStreamRef.current = stream;
      setRemoteMediaStream(stream);

      // 원격 미디어 트랙 상태 모니터링 및 재생 보장
      if (e.track) {
        e.track.enabled = true;
        e.track.onmute = () => console.warn("⚠️ Remote video track muted (Host canvas idle or throttling)");
        e.track.onunmute = () => {
          console.log("✅ Remote video track unmuted and active");
          if (remoteVideoRef.current) {
            remoteVideoRef.current.play().catch(() => {});
          }
        };
        e.track.onended = () => console.log("🛑 Remote video track ended");
      }

      if (remoteVideoRef.current) {
        const v = remoteVideoRef.current;
        v.srcObject = stream;
        v.muted = true;
        v.play().catch((err) => console.error("Play error on ontrack:", err));
      }
    };
    peer.onconnectionstatechange = () => {
      console.log("📡 WebRTC Connection State:", peer.connectionState);
      if (peer.connectionState === "connected") {
        setStatus("Connected");
        setIsConnected(true);
        reconnectAttemptsRef.current = 0;
        setReconnectNotice(null);
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }
      } else if (
        peer.connectionState === "disconnected" ||
        peer.connectionState === "failed"
      ) {
        if (isHostRef.current) {
          handleHostGuestDisconnected();
        } else if (!isExplicitDisconnectRef.current && targetId && targetPin) {
          // 지능형 지수 백오프 자동 재연결 루틴 (1.5s, 3s, 6s)
          if (reconnectAttemptsRef.current < 3) {
            reconnectAttemptsRef.current += 1;
            const attempt = reconnectAttemptsRef.current;
            const delay = Math.min(1500 * Math.pow(2, attempt - 1), 6000);
            const notice = `네트워크 불안정 감지: ${delay / 1000}초 후 자동 복구 시도 (${attempt}/3)...`;
            console.warn(`[SyncLink] ${notice}`);
            setStatus("Reconnecting");
            setReconnectNotice(notice);

            if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
            reconnectTimeoutRef.current = setTimeout(() => {
              if (!isExplicitDisconnectRef.current) {
                try {
                  peerRef.current?.close();
                  peerRef.current = null;
                } catch {}
                connectToDevice(targetId, targetPin);
              }
            }, delay);
          } else {
            console.warn("[SyncLink] 최대 재연결 시도 횟수(3회) 초과");
            setReconnectNotice("재연결 실패. 세션을 종료합니다.");
            setTimeout(() => {
              endSession();
            }, 1800);
          }
        } else {
          endSession();
        }
      } else if (peer.connectionState === "closed") {
        if (isHostRef.current) {
          handleHostGuestDisconnected();
        } else {
          endSession();
        }
      }
    };
    return peer;
  };

  const processCandidateQueue = async (peer: RTCPeerConnection) => {
    while (candidateQueue.current.length > 0) {
      const c = candidateQueue.current.shift();
      if (c) peer.addIceCandidate(c);
    }
  };

  // Tauri KVM Flow Event Listeners
  useEffect(() => {
    let unlistenEntered: (() => void) | undefined;
    let unlistenDelta: (() => void) | undefined;
    let unlistenBtn: (() => void) | undefined;
    let unlistenWheel: (() => void) | undefined;
    let unlistenKey: (() => void) | undefined;
    let unlistenExited: (() => void) | undefined;

    const setupListeners = async () => {
      unlistenEntered = await listen("kvm-entered", (e: any) => {
        setIsControllingFlowRemote(true);
        if (flowChannelRef.current?.readyState === "open") {
          flowChannelRef.current.send(
            JSON.stringify({
              type: "enter",
              direction: flowDirection,
              normX: e.payload?.normalizedX,
              normY: e.payload?.normalizedY,
            })
          );
        }
      });

      unlistenDelta = await listen("kvm-mouse-delta", (e: any) => {
        if (flowChannelRef.current?.readyState === "open") {
          flowChannelRef.current.send(
            JSON.stringify({
              type: "delta",
              dx: e.payload?.dx,
              dy: e.payload?.dy,
            })
          );
        }
      });

      unlistenBtn = await listen("kvm-mouse-button", (e: any) => {
        if (flowChannelRef.current?.readyState === "open") {
          flowChannelRef.current.send(
            JSON.stringify({
              type: "button",
              button: e.payload?.button,
              state: e.payload?.state,
            })
          );
        }
      });

      unlistenWheel = await listen("kvm-mouse-wheel", (e: any) => {
        if (flowChannelRef.current?.readyState === "open") {
          flowChannelRef.current.send(
            JSON.stringify({
              type: "wheel",
              deltaY: e.payload?.deltaY,
            })
          );
        }
      });

      unlistenKey = await listen("kvm-key", (e: any) => {
        if (flowChannelRef.current?.readyState === "open") {
          flowChannelRef.current.send(
            JSON.stringify({
              type: "key",
              key: e.payload?.key,
              state: e.payload?.state,
            })
          );
        }
      });

      unlistenExited = await listen("kvm-exited", () => {
        setIsControllingFlowRemote(false);
        if (flowChannelRef.current?.readyState === "open") {
          flowChannelRef.current.send(JSON.stringify({ type: "exit" }));
        }
      });
    };

    setupListeners();

    return () => {
      if (unlistenEntered) unlistenEntered();
      if (unlistenDelta) unlistenDelta();
      if (unlistenBtn) unlistenBtn();
      if (unlistenWheel) unlistenWheel();
      if (unlistenKey) unlistenKey();
      if (unlistenExited) unlistenExited();
    };
  }, [flowDirection]);

  // Sync KVM Mode to Rust Backend (Only Guest controls remote, Host must NOT trap its mouse)
  useEffect(() => {
    if (isConnected && flowMode === "flow" && !isHostRef.current) {
      invoke("enable_kvm_mode", {
        enabled: true,
        direction: flowDirection,
        screenWidth: availableMonitors[0]?.width || 1920,
        screenHeight: availableMonitors[0]?.height || 1080,
      }).catch((e) => console.error("Failed to enable KVM mode:", e));
    } else {
      invoke("enable_kvm_mode", {
        enabled: false,
        direction: flowDirection,
        screenWidth: 1920,
        screenHeight: 1080,
      }).catch(() => {});
      invoke("release_kvm_control").catch(() => {});
      setIsControllingFlowRemote(false);
    }
  }, [isConnected, flowMode, flowDirection, availableMonitors]);

  // Initialize Socket.io Connection
  useEffect(() => {
    if (socketRef.current) {
      socketRef.current.disconnect();
    }

    const cleanUrl = normalizeServerUrl(serverUrl);
    if (!cleanUrl) {
      setIsServerConnected(false);
      return;
    }

    const socket = io(cleanUrl, {
      transports: ["websocket", "polling"],
      reconnectionAttempts: 10,
      reconnectionDelay: 2000,
      timeout: 8000,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      console.log("✅ Connected to signaling server:", socket.id);
      setIsServerConnected(true);
      // Auto-register host if hosting was active or autoHostStandby is enabled (only on main window)
      if (isMainWindow && (isHostRef.current || autoHostStandbyRef.current)) {
        if (myDeviceId && myPin) {
          socket.emit("register-host", {
            roomId: myDeviceId,
            password: myPin,
            deviceName: myDeviceName,
            platform: /macintosh|mac os x/i.test(navigator.userAgent) ? "macos" : "windows",
          });
          isHostRef.current = true;
          setStatus(autoHostStandbyRef.current ? "Standby" : "Ready");
          console.log("🖥️ Auto registered host standby for Room:", myDeviceId);
        }
      }
    });

    socket.on("disconnect", () => {
      console.log("❌ Disconnected from signaling server");
      setIsServerConnected(false);
    });

    socket.on("connect_error", (err) => {
      console.warn("⚠️ Signaling connection error:", err.message);
      setIsServerConnected(false);
    });

    socket.on("host-registered", (res) => {
      console.log("🖥️ Host registered response:", res);
    });

    // 🔑 Guest Auth Response
    socket.on("auth-response", async (res: { success: boolean; error?: string; roomId?: string; deviceName?: string; hostSocketId?: string; platform?: string }) => {
      setIsConnecting(false);
      if (res.success && res.roomId) {
        setAuthError(null);
        setSessionRoomId(res.roomId);
        setSessionDeviceName(res.deviceName || "Remote PC");
        if (res.platform) {
          setRemoteHostOS(res.platform);
        } else if (res.deviceName && /mac|apple|darwin/i.test(res.deviceName)) {
          setRemoteHostOS("macos");
        } else {
          setRemoteHostOS("windows");
        }
        setIsConnected(true);
        setIsHostMode(false);
        isHostRef.current = false;
        setStatus("Connecting WebRTC...");
        setActiveSessionTabId("session_primary");
        setSplitLeftTabId("session_primary");

        if (connectingFromTabRef.current) {
          const fromTab = connectingFromTabRef.current;
          setPendingTabs((prev) => prev.filter((t) => t.id !== fromTab));
          if (splitRightTabId === fromTab) {
            setSplitRightTabId("session_primary");
          }
          connectingFromTabRef.current = null;
        }

        // Expand window to resizable remote desktop view (only in screen mode)
        if (flowModeRef.current !== "flow") {
          try {
            await invoke("set_window_session_mode", { isSession: true });
          } catch (e) {
            console.warn("Failed to set window session mode:", e);
          }
        }

        // Save to recent devices
        addRecentDevice(res.roomId, res.deviceName, targetPin);

        if (saveToBookAfterConnect && !savedDevices.some((d) => d.id === res.roomId)) {
          addSavedDevice(res.roomId, res.deviceName || `PC ${res.roomId}`, targetPin, "");
        }
      } else {
        setAuthError(res.error || "인증에 실패했어요.");
        setIsConnected(false);
        connectingFromTabRef.current = null;
      }
    });

    // WebRTC Signaling
    socket.on("user-connected", async (payload: any) => {
      if (!isHostRef.current) return;
      const guestId = typeof payload === "string" ? payload : payload.guestId;
      connectedGuestIdRef.current = guestId;
      const requestedMode = (typeof payload === "object" && payload.mode) ? payload.mode : flowModeRef.current;
      setFlowMode(requestedMode);
      flowModeRef.current = requestedMode;
      console.log(`🔌 Guest (${guestId}) connected. Starting session in mode:`, requestedMode);
      setStatus(`Guest connected. Negotiating (${requestedMode} mode)...`);

      // Automatically wake display and dismiss lock screensaver for incoming guest
      invoke("wake_remote_display").catch(() => {});

      // Start screen capture on demand only if NOT in Flow mode!
      if (requestedMode !== "flow" && !isScreenCapturingRef.current) {
        if (captureCanvasRef.current) {
          captureCanvasRef.current.width = 1920;
          captureCanvasRef.current.height = 1080;
        }
        try {
          await invoke("start_screen_capture", {
            monitorIndex: hostMonitorIndex,
            fps: hostFps,
            quality: hostQuality,
          });
          isScreenCapturingRef.current = true;
          setIsHostingActive(true);
        } catch (err) {
          console.error("Screen capture start error on guest connect:", err);
        }
      }

      peerRef.current?.close();
      const peer = createPeerConnection(guestId);
      if (requestedMode !== "flow" && captureCanvasRef.current) {
        const canvas = captureCanvasRef.current;
        // 초기 프레임을 칠해 WebKit/Safari의 captureStream이 첫 프레임을 즉시 인코딩하도록 보장
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#0f172a";
          ctx.fillRect(0, 0, canvas.width || 1920, canvas.height || 1080);
        }
        const stream = (canvas as any).captureStream(hostFps);
        stream.getTracks().forEach((track: any) => peer.addTrack(track, stream));
      }
      peerRef.current = peer;

      try {
        const offer = await peer.createOffer();
        const prioritizedOffer = {
          type: offer.type,
          sdp: preferH264(offer.sdp || ""),
        } as RTCSessionDescriptionInit;
        await peer.setLocalDescription(prioritizedOffer);
        socket.emit("offer", { target: guestId, caller: socket.id, sdp: prioritizedOffer, mode: requestedMode });
      } catch (e) {
        console.error("Offer error:", e);
      }
    });

    socket.on("offer", async (payload) => {
      peerRef.current?.close();
      if (payload.mode) {
        setFlowMode(payload.mode);
        flowModeRef.current = payload.mode;
      }
      const peer = createPeerConnection(payload.caller);
      peerRef.current = peer;
      try {
        const remoteOffer = {
          type: payload.sdp.type,
          sdp: preferH264(payload.sdp.sdp || ""),
        } as RTCSessionDescriptionInit;
        await peer.setRemoteDescription(remoteOffer);
        processCandidateQueue(peer);
        const answer = await peer.createAnswer();
        const prioritizedAnswer = {
          type: answer.type,
          sdp: preferH264(answer.sdp || ""),
        } as RTCSessionDescriptionInit;
        await peer.setLocalDescription(prioritizedAnswer);
        socket.emit("answer", { target: payload.caller, sdp: prioritizedAnswer });
        setIsConnected(true);
      } catch (e) {
        console.error("Answer error:", e);
      }
    });

    socket.on("answer", async (payload) => {
      if (peerRef.current) {
        const remoteAnswer = {
          type: payload.sdp.type,
          sdp: preferH264(payload.sdp.sdp || ""),
        } as RTCSessionDescriptionInit;
        await peerRef.current.setRemoteDescription(remoteAnswer);
        processCandidateQueue(peerRef.current);
        setStatus("Session Active");
        setIsConnected(true);
      }
    });

    socket.on("ice-candidate", async (payload) => {
      const peer = peerRef.current;
      if (peer && peer.remoteDescription) {
        await peer.addIceCandidate(payload.candidate).catch((e) => console.error(e));
      } else {
        candidateQueue.current.push(payload.candidate);
      }
    });

    // 🎮 Control Events (WebSocket Fallback Handler)
    socket.on("control-event", executeControlEvent);

    // 📋 Clipboard Sync Event
    socket.on("clipboard-sync", async (payload: { text: string }) => {
      if (payload.text && payload.text !== lastClipboardTextRef.current) {
        lastClipboardTextRef.current = payload.text;
        try {
          await invoke("set_clipboard_text", { text: payload.text });
          console.log("📋 Clipboard synced successfully from remote");
        } catch (err) {
          console.error("Failed to set clipboard:", err);
        }
      }
    });

    // ⚡ Quality & FPS Change Event
    socket.on("quality-change", async (payload: { fps?: number; quality?: number }) => {
      if (isHostRef.current) {
        try {
          await invoke("update_capture_settings", {
            fps: payload.fps,
            quality: payload.quality,
          });
          if (payload.fps) setHostFps(payload.fps);
          if (payload.quality) setHostQuality(payload.quality);
        } catch (err) {
          console.error("Failed to update capture settings:", err);
        }
      }
    });

    // Host Offline Notification
    socket.on("host-offline", () => {
      if (!isHostRef.current) {
        showDialog({
          type: "info",
          title: "연결 종료",
          message: "호스트와의 원격 제어 연결이 종료되었습니다.",
        });
        endSession();
      }
    });

    // Guest Disconnected Notification (Host receives this)
    socket.on("guest-disconnected", (payload: any) => {
      if (!isHostRef.current) return;
      const disconnectedGuestId = typeof payload === "string" ? payload : payload?.guestId;
      if (disconnectedGuestId && connectedGuestIdRef.current && disconnectedGuestId !== connectedGuestIdRef.current) {
        console.log(`ℹ️ Ignoring guest-disconnected from non-active guest: ${disconnectedGuestId} (Active: ${connectedGuestIdRef.current})`);
        return;
      }
      connectedGuestIdRef.current = null;
      handleHostGuestDisconnected();
    });

    return () => {
      socket.disconnect();
    };
  }, [serverUrl, myDeviceId, myPin, myDeviceName]);

  // Keep auto-standby registration active when credentials or connection change (ONLY on main window)
  useEffect(() => {
    if (!isMainWindow) return;
    if (!socketRef.current || !isServerConnected) return;
    if (autoHostStandby && myDeviceId && myPin) {
      socketRef.current.emit("register-host", {
        roomId: myDeviceId,
        password: myPin,
        deviceName: myDeviceName,
        platform: /macintosh|mac os x/i.test(navigator.userAgent) ? "macos" : "windows",
      });
      isHostRef.current = true;
      setStatus("Standby");
      console.log("⚡ Auto Unattended Standby registered for Room:", myDeviceId);
    }
  }, [isMainWindow, autoHostStandby, isServerConnected, myDeviceId, myPin, myDeviceName]);

  // Video Frame Listener from Rust (Always active to eliminate 0-frame delay on guest connect)
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let isMounted = true;
    const startListening = async () => {
      try {
        unlisten = await listen<string>("video-frame", (event) => {
          if (!isMounted) return;
          const canvas = captureCanvasRef.current;
          if (!canvas) return;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;
          const img = new Image();
          img.onload = () => {
            if (!isMounted) return;
            if (canvas.width !== img.width) canvas.width = img.width;
            if (canvas.height !== img.height) canvas.height = img.height;
            ctx.drawImage(img, 0, 0);
          };
          img.src = `data:image/jpeg;base64,${event.payload}`;
        });
      } catch (e) {
        console.error("Failed to setup video-frame listener:", e);
      }
    };
    startListening();
    return () => {
      isMounted = false;
      if (unlisten) unlisten();
    };
  }, []);

  // Periodic Clipboard Sync (Both Host and Guest via WebRTC DataChannel & Socket)
  useEffect(() => {
    if (!isConnected || !autoClipboardSync) return;

    const interval = setInterval(async () => {
      try {
        const currentText = await invoke<string>("get_clipboard_text");
        if (currentText && currentText !== lastClipboardTextRef.current) {
          lastClipboardTextRef.current = currentText;
          socketRef.current?.emit("clipboard-sync", {
            targetRoom: sessionRoomId || myDeviceId,
            text: currentText,
          });
          if (controlChannelRef.current && controlChannelRef.current.readyState === "open") {
            controlChannelRef.current.send(JSON.stringify({
              type: "clipboard-sync",
              text: currentText,
            }));
          }
        }
      } catch {
        // clipboard read errors ignored
      }
    }, 750);

    return () => clearInterval(interval);
  }, [isConnected, autoClipboardSync, sessionRoomId, myDeviceId]);

  // Periodic Ping Measurement
  useEffect(() => {
    if (!isConnected) return;
    const interval = setInterval(() => {
      const start = Date.now();
      socketRef.current?.emit("ping-check", start, (sentTime: number) => {
        setPing(Date.now() - sentTime);
      });
    }, 2000);
    return () => clearInterval(interval);
  }, [isConnected]);

  // Start Hosting (Manual immediate start)
  const startHosting = async () => {
    if (!isMainWindow) {
      showDialog({
        type: "warning",
        title: "호스트 시작 불가",
        message: "호스트(화면 공유)는 메인 창에서만 실행할 수 있습니다.\n새 창은 다른 PC에 동시 접속하기 위한 전용 세션 창입니다.",
      });
      return;
    }
    if (!myPin) {
      showDialog({
        type: "warning",
        title: "PIN 번호 필요",
        message: "무인 접속을 위한 PIN 비밀번호를 설정해 주세요.",
      });
      return;
    }
    isHostRef.current = true;
    setIsHostingActive(true);
    setIsHostMode(true);
    setSessionRoomId(myDeviceId);
    setSessionDeviceName(myDeviceName);
    setStatus("Hosting Active");

    socketRef.current?.emit("register-host", {
      roomId: myDeviceId,
      password: myPin,
      deviceName: myDeviceName,
      platform: /macintosh|mac os x/i.test(navigator.userAgent) ? "macos" : "windows",
    });

    if (captureCanvasRef.current) {
      captureCanvasRef.current.width = 1920;
      captureCanvasRef.current.height = 1080;
    }

    try {
      await invoke("start_screen_capture", {
        monitorIndex: hostMonitorIndex,
        fps: hostFps,
        quality: hostQuality,
      });
      isScreenCapturingRef.current = true;
    } catch (err) {
      console.error("Start host error:", err);
      setIsHostingActive(false);
      isHostRef.current = false;
      isScreenCapturingRef.current = false;
    }
  };

  // Stop Hosting (Manual stop)
  const stopHosting = async () => {
    setIsHostingActive(false);
    setIsHostMode(false);
    setIsConnected(false);
    peerRef.current?.close();
    peerRef.current = null;
    controlChannelRef.current?.close();
    controlChannelRef.current = null;
    flowChannelRef.current?.close();
    flowChannelRef.current = null;
    if (isScreenCapturingRef.current) {
      await invoke("stop_screen_capture").catch(() => {});
      isScreenCapturingRef.current = false;
    }
    if (autoHostStandby) {
      isHostRef.current = true;
      setStatus("Standby");
    } else {
      isHostRef.current = false;
      setStatus("Ready");
    }
  };

  // ─── Primary & Multi-Session Unified Computations ───
  const primarySession: RemoteSession | null = isConnected
    ? {
        id: "session_primary",
        roomId: sessionRoomId,
        deviceName: sessionDeviceName || `PC ${sessionRoomId}`,
        pin: targetPin,
        mode: flowMode,
        socket: socketRef.current,
        peer: peerRef.current,
        controlChannel: controlChannelRef.current,
        flowChannel: flowChannelRef.current,
        remoteStream: remoteMediaStream || remoteStreamRef.current,
        status,
        ping,
        fps: sessionFps,
        quality: sessionQuality,
        monitor: sessionMonitor,
        isBlackScreen,
        guestCursor,
        createdAt: Date.now(),
      }
    : null;

  const allActiveSessions: RemoteSession[] = [
    ...(primarySession ? [primarySession] : []),
    ...secondarySessions,
  ];

  const sessionTabs: TabItem[] = [
    {
      id: "dashboard",
      type: "dashboard",
      title: "메인 대시보드",
    },
    ...pendingTabs.map((p) => ({
      id: p.id,
      type: "new_session" as const,
      title: p.title,
      subtitle: "원격 기기 연결 대기 중",
    })),
    ...allActiveSessions.map((s) => ({
      id: s.id,
      type: "session" as const,
      title: s.deviceName || formatDeviceId(s.roomId),
      subtitle: `기기 ID: ${formatDeviceId(s.roomId)}`,
      roomId: s.roomId,
      status: s.status,
      ping: s.ping,
      isConnected: s.status === "Connected",
    })),
  ];

  // Connect as Guest (Smart Multi-Session Dispatcher)
  const connectToDevice = (target: string, pin: string) => {
    const cleanId = target.replace(/\s+/g, "");
    if (!cleanId) {
      showDialog({
        type: "warning",
        title: "기기 ID 입력 필요",
        message: "접속할 9자리 기기 ID를 입력해 주세요.",
      });
      return;
    }

    // 이미 접속된 동일 기기가 있는지 확인
    const alreadyConnected = allActiveSessions.find((s) => s.roomId === cleanId);
    if (alreadyConnected) {
      setActiveSessionTabId(alreadyConnected.id);
      showDialog({
        type: "info",
        title: "이미 연결된 기기",
        message: `이미 연결되어 있는 세션(${alreadyConnected.deviceName}) 탭으로 이동합니다.`,
      });
      return;
    }

    // 이미 기본 세션이 연결되어 있다면 -> 보조 동시 세션(Secondary Session)으로 연결!
    if (isConnected) {
      startSecondaryConnection(cleanId, pin);
      return;
    }

    // 기본 세션 연결 시작
    isExplicitDisconnectRef.current = false;
    reconnectAttemptsRef.current = 0;
    setReconnectNotice(null);
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    setIsConnecting(true);
    setAuthError(null);

    socketRef.current?.emit("auth-connect", {
      roomId: cleanId,
      password: pin,
      mode: flowModeRef.current,
    });
  };

  const startSecondaryConnection = (targetRoomId: string, pin: string, sourceTabId?: string) => {
    setIsConnecting(true);
    const cleanUrl = normalizeServerUrl(serverUrl);
    const cleanTargetRoomId = targetRoomId.replace(/\s+/g, "");
    const newSessionId = `session_${cleanTargetRoomId}_${Date.now()}`;

    const controller = startSecondarySession({
      sessionId: newSessionId,
      serverUrl: cleanUrl,
      targetRoomId: cleanTargetRoomId,
      targetPin: pin,
      mode: "screen",
      onStream: (stream) => {
        setSecondarySessions((prev) =>
          prev.map((s) => (s.id === newSessionId || s.roomId === cleanTargetRoomId ? { ...s, remoteStream: stream, status: "Connected" } : s))
        );
      },
      onStatusChange: (newStatus) => {
        setSecondarySessions((prev) =>
          prev.map((s) => (s.id === newSessionId || s.roomId === cleanTargetRoomId ? { ...s, status: newStatus } : s))
        );
      },
      onClose: () => {
        handleCloseSessionTab(newSessionId);
      },
      onPing: (latency) => {
        setSecondarySessions((prev) =>
          prev.map((s) => (s.id === newSessionId || s.roomId === cleanTargetRoomId ? { ...s, ping: latency } : s))
        );
      },
    });

    const newSession = controller.getSession();
    secondaryControllersRef.current.set(newSessionId, controller);

    setSecondarySessions((prev) => [...prev, newSession]);
    setIsConnecting(false);

    if (sourceTabId) {
      setPendingTabs((prev) => prev.filter((t) => t.id !== sourceTabId));
    }

    addRecentDevice(targetRoomId, `PC ${targetRoomId}`, pin);
    if (saveToBookAfterConnect && !savedDevices.some((d) => d.id === targetRoomId)) {
      addSavedDevice(targetRoomId, `PC ${targetRoomId}`, pin, "");
    }

    // 💡 두 화면을 동시에 옆에 둘 수 있도록 자동으로 나란히 2분할(Split View) 활성화!
    setLayoutMode("split");
    if (sourceTabId && splitLeftTabId === sourceTabId) {
      setSplitLeftTabId(newSession.id);
      setSplitRightTabId(primarySession ? primarySession.id : "dashboard");
      setFocusedPane("left");
    } else {
      setSplitLeftTabId(primarySession ? primarySession.id : "dashboard");
      setSplitRightTabId(newSession.id);
      setFocusedPane("right");
    }
    setActiveSessionTabId(newSession.id);
  };

  // 새 세션 탭에서 원격 연결 시도
  const handleConnectFromNewSessionTab = (
    targetId: string,
    pin: string,
    mode: "screen" | "flow",
    sourceTabId: string
  ) => {
    flowModeRef.current = mode;
    const cleanId = targetId.replace(/\s+/g, "");

    // 이미 접속된 동일 기기가 있는지 확인
    const alreadyConnected = allActiveSessions.find((s) => s.roomId === cleanId);
    if (alreadyConnected) {
      setPendingTabs((prev) => prev.filter((t) => t.id !== sourceTabId));
      setActiveSessionTabId(alreadyConnected.id);
      showDialog({
        type: "info",
        title: "이미 연결된 기기",
        message: `이미 연결되어 있는 세션(${alreadyConnected.deviceName}) 탭으로 이동합니다.`,
      });
      return;
    }

    if (isConnected) {
      startSecondaryConnection(cleanId, pin, sourceTabId);
    } else {
      connectingFromTabRef.current = sourceTabId;
      connectToDevice(cleanId, pin);
    }
  };

  // 탭 선택
  const handleSelectSessionTab = (tabId: string) => {
    setActiveSessionTabId(tabId);
    if (layoutMode === "split") {
      if (focusedPane === "left") {
        setSplitLeftTabId(tabId);
      } else {
        setSplitRightTabId(tabId);
      }
    }
  };

  // 탭 닫기 (세션 종료 또는 새 세션 탭 닫기)
  const handleCloseSessionTab = (tabId: string) => {
    if (tabId === "dashboard") return;

    if (tabId.startsWith("new_session_")) {
      setPendingTabs((prev) => prev.filter((p) => p.id !== tabId));
      if (activeSessionTabId === tabId) {
        const fallbackId = primarySession?.id || (secondarySessions.length > 0 ? secondarySessions[0].id : "dashboard");
        setActiveSessionTabId(fallbackId);
      }
      if (layoutMode === "split") {
        if (splitRightTabId === tabId) {
          setSplitRightTabId("");
          setLayoutMode("single");
        } else if (splitLeftTabId === tabId) {
          setSplitLeftTabId("dashboard");
        }
      }
      return;
    }

    if (tabId === "session_primary") {
      endSession();
      setActiveSessionTabId("dashboard");
      if (layoutMode === "split") {
        if (secondarySessions.length > 0) {
          setSplitLeftTabId("dashboard");
          setSplitRightTabId(secondarySessions[0].id);
        } else {
          setLayoutMode("single");
        }
      }
      return;
    }

    const controller = secondaryControllersRef.current.get(tabId);
    if (controller) {
      controller.close();
      secondaryControllersRef.current.delete(tabId);
    }
    setSecondarySessions((prev) => prev.filter((s) => s.id !== tabId));

    if (activeSessionTabId === tabId) {
      setActiveSessionTabId(primarySession ? primarySession.id : "dashboard");
    }

    if (layoutMode === "split") {
      if (splitRightTabId === tabId) {
        setSplitRightTabId("");
        setLayoutMode("single");
      } else if (splitLeftTabId === tabId) {
        setSplitLeftTabId("dashboard");
      }
    }
  };

  // 레이아웃 모드 토글 (단일 <-> 나란히 2분할)
  const handleToggleLayoutMode = () => {
    if (layoutMode === "single") {
      setLayoutMode("split");
      if (allActiveSessions.length >= 2) {
        setSplitLeftTabId(allActiveSessions[0].id);
        setSplitRightTabId(allActiveSessions[1].id);
      } else if (allActiveSessions.length === 1) {
        setSplitLeftTabId(allActiveSessions[0].id);
        setSplitRightTabId("dashboard");
      } else {
        setSplitLeftTabId("dashboard");
        setSplitRightTabId("dashboard");
      }
    } else {
      setLayoutMode("single");
    }
  };



  // 좌우 패널 맞바꾸기 (Swap Split Panes)
  const handleSwapSplitPanes = () => {
    const tempLeft = splitLeftTabId;
    setSplitLeftTabId(splitRightTabId || "dashboard");
    setSplitRightTabId(tempLeft || "dashboard");
  };

  // ─── Multi-Session Tab & Split View Keyboard Shortcuts ───
  useEffect(() => {
    const handleTabShortcuts = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      const isCtrlOrCmd = e.ctrlKey || e.metaKey;

      // 1. Ctrl + \ : 단일 화면 <-> 나란히 2분할(Split View) 토글
      if (isCtrlOrCmd && (e.key === "\\" || e.code === "Backslash")) {
        e.preventDefault();
        handleToggleLayoutMode();
        return;
      }

      // 2. Ctrl + Shift + S : 2분할 뷰 좌우 화면 맞바꾸기
      if (isCtrlOrCmd && e.shiftKey && (e.key === "S" || e.key === "s")) {
        e.preventDefault();
        handleSwapSplitPanes();
        return;
      }

      // 3. Ctrl + T : 새 연결 탭 열기
      if (isCtrlOrCmd && !e.shiftKey && (e.key === "t" || e.key === "T")) {
        e.preventDefault();
        handleNewConnectionRequest();
        return;
      }

      // 4. Ctrl + W : 현재 활성 세션 탭 닫기
      if (isCtrlOrCmd && !e.shiftKey && (e.key === "w" || e.key === "W")) {
        if (activeSessionTabId !== "dashboard") {
          e.preventDefault();
          handleCloseSessionTab(activeSessionTabId);
          return;
        }
      }

      // 5. Ctrl + 1 ~ 9 : 탭 바로 가기
      if (isCtrlOrCmd && !e.shiftKey) {
        const num = parseInt(e.key, 10);
        if (!isNaN(num) && num >= 1 && num <= sessionTabs.length) {
          e.preventDefault();
          handleSelectSessionTab(sessionTabs[num - 1].id);
          return;
        }
      }
    };

    window.addEventListener("keydown", handleTabShortcuts);
    return () => window.removeEventListener("keydown", handleTabShortcuts);
  }, [layoutMode, activeSessionTabId, splitLeftTabId, splitRightTabId, sessionTabs]);

  // Add Recent Device
  const addRecentDevice = (id: string, name?: string, pin?: string) => {
    setRecentDevices((prev) => {
      const filtered = prev.filter((d) => d.id !== id);
      return [{ id, name, pin, lastConnected: Date.now() }, ...filtered].slice(0, 5);
    });
  };

  // Add Saved Device
  const addSavedDevice = (id: string, name: string, pin?: string, memo?: string) => {
    const cleanId = id.replace(/\s+/g, "");
    setSavedDevices((prev) => {
      const filtered = prev.filter((d) => d.id !== cleanId);
      return [{ id: cleanId, name, pin, memo, createdAt: Date.now() }, ...filtered];
    });
  };

  // Remove Saved Device
  const removeSavedDevice = (id: string) => {
    setSavedDevices((prev) => prev.filter((d) => d.id !== id));
  };

  // Update Saved Device Name
  const updateSavedDeviceName = (id: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setSavedDevices((prev) =>
      prev.map((d) => (d.id === id ? { ...d, name: trimmed } : d))
    );
    setRecentDevices((prev) =>
      prev.map((d) => (d.id === id ? { ...d, name: trimmed } : d))
    );
  };

  // End Current Session
  const endSession = () => {
    try {
      isExplicitDisconnectRef.current = true;
      reconnectAttemptsRef.current = 0;
      setReconnectNotice(null);
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }

      // 1. 전체화면 상태인 경우 즉시 전체화면 해제
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
      setIsFullscreen(false);

      // 2. 게스트 연결 종료 알림 전송
      if (!isHostRef.current && sessionRoomId) {
        socketRef.current?.emit("guest-disconnect", { roomId: sessionRoomId });
      }

      // 3. WebRTC 피어 및 채널 정리
      peerRef.current?.close();
      peerRef.current = null;
      flowChannelRef.current?.close();
      flowChannelRef.current = null;
      controlChannelRef.current?.close();
      controlChannelRef.current = null;
      remoteStreamRef.current = null;
      setRemoteMediaStream(null);
      setIsConnected(false);
      setIsBlackScreen(false);
      setIsPrivacyCover(false);
      setIsControllingFlowRemote(false);

      // 4. KVM 모드 정리
      if (flowModeRef.current === "flow") {
        invoke("enable_kvm_mode", {
          enabled: false,
          direction: flowDirection,
          screenWidth: 1920,
          screenHeight: 1080,
        }).catch(() => {});
        invoke("release_kvm_control").catch(() => {});
      }

      setStatus("Ready");
      setPing(null);

      // 5. 호스트 창 복구 (메인 창인 경우)
      if (isMainWindow && isHostRef.current) {
        setIsHostingActive(false);
        isHostRef.current = false;
        invoke("set_privacy_mode", { enabled: false }).catch(() => {});
        invoke("restore_host_window").catch(() => {});
      }

      // 6. 메인 창은 대시보드 크기로 복구, 서브 윈도우(새 창 세션)는 세션 종료 시 창 자동 닫기
      if (isMainWindow) {
        invoke("set_window_session_mode", { isSession: false }).catch(() => {});
      } else {
        setTimeout(async () => {
          try {
            await invoke("close_window");
          } catch {
            const appWindow = getCurrentWebviewWindow();
            appWindow.destroy().catch(() => {});
          }
        }, 100);
      }
    } catch (err) {
      console.error("Error ending session:", err);
    }
  };

  // Immediate Video Stream Attach (Reactive to remoteMediaStream arrival)
  useEffect(() => {
    const stream = remoteMediaStream || remoteStreamRef.current;
    if (isConnected && !isHostMode && remoteVideoRef.current && stream) {
      const v = remoteVideoRef.current;
      if (v.srcObject !== stream) {
        v.srcObject = stream;
      }
      v.play().catch((err) => console.error("Auto play error in stream effect:", err));
      v.onloadedmetadata = () => {
        v.play().catch(() => {});
      };
    }
  }, [isConnected, isHostMode, remoteMediaStream]);

  // Send remote control event: Direct WebRTC DataChannel (P2P ~1-3ms) with WebSocket fallback
  const sendControlEvent = (payload: any) => {
    if (controlChannelRef.current && controlChannelRef.current.readyState === "open") {
      try {
        controlChannelRef.current.send(JSON.stringify(payload));
        return;
      } catch (e) {
        console.warn("DataChannel send failed, falling back to WebSocket:", e);
      }
    }
    socketRef.current?.emit("control-event", {
      ...payload,
      targetRoom: sessionRoomId,
    });
  };

  // Guest Input Handlers (Full Mouse Down, Up, Drag, Right-click & Long-press Support)
  const handleRemoteInput = (e: React.MouseEvent, type: string) => {
    if (isHostRef.current) return;
    const video = (e.currentTarget.tagName === "VIDEO" ? e.currentTarget : remoteVideoRef.current) as HTMLVideoElement;
    if (!video) return;

    if (type === "mousedown" || type === "click") {
      const wrapper = video.parentElement;
      if (wrapper) wrapper.focus();
    }

    const rect = video.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    // 비디오 원본 비율과 엘리먼트 크기 기반 오차 보정 (primaryFitMode 대응)
    const vWidth = video.videoWidth > 0 ? video.videoWidth : 1920;
    const vHeight = video.videoHeight > 0 ? video.videoHeight : 1080;
    const videoRatio = vWidth / vHeight;
    const elemRatio = rect.width / rect.height;

    let x = 0;
    let y = 0;

    if (primaryFitMode === "fill") {
      // 꽉 채우기 (Stretch): 직사각형 전체 영역에 1:1 선형 매핑
      x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    } else if (primaryFitMode === "cover") {
      // 영역 채움 (Cover): 넘치는 축을 기준으로 잘려나간 오프셋 역보정
      let renderWidth = rect.width;
      let renderHeight = rect.height;
      let offsetX = 0;
      let offsetY = 0;

      if (elemRatio > videoRatio) {
        renderHeight = rect.width / videoRatio;
        offsetY = (rect.height - renderHeight) / 2;
      } else {
        renderWidth = rect.height * videoRatio;
        offsetX = (rect.width - renderWidth) / 2;
      }

      const clickX = e.clientX - rect.left - offsetX;
      const clickY = e.clientY - rect.top - offsetY;
      x = Math.max(0, Math.min(1, clickX / renderWidth));
      y = Math.max(0, Math.min(1, clickY / renderHeight));
    } else {
      // 비율 맞춤 (Contain): 레터박스 여백 제외 정밀 오프셋 보정
      let renderWidth = rect.width;
      let renderHeight = rect.height;
      let offsetX = 0;
      let offsetY = 0;

      if (elemRatio > videoRatio) {
        renderWidth = rect.height * videoRatio;
        offsetX = (rect.width - renderWidth) / 2;
      } else {
        renderHeight = rect.width / videoRatio;
        offsetY = (rect.height - renderHeight) / 2;
      }

      const clickX = e.clientX - rect.left - offsetX;
      const clickY = e.clientY - rect.top - offsetY;
      x = Math.max(0, Math.min(1, clickX / renderWidth));
      y = Math.max(0, Math.min(1, clickY / renderHeight));
    }

    const buttonName = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";

    if (type === "mousemove") {
      sendControlEvent({
        type: "mousemove",
        x,
        y,
        monitorIndex: sessionMonitor,
      });
    } else if (type === "mousedown") {
      setGuestCursor((prev) => ({ ...prev, clicking: true }));
      sendControlEvent({
        type: "mousedown",
        button: buttonName,
        x,
        y,
        monitorIndex: sessionMonitor,
      });
    } else if (type === "mouseup") {
      setGuestCursor((prev) => ({ ...prev, clicking: false }));
      sendControlEvent({
        type: "mouseup",
        button: buttonName,
        x,
        y,
        monitorIndex: sessionMonitor,
      });
    } else if (type === "contextmenu") {
      e.preventDefault();
      e.stopPropagation();
      // Safe fallback if mousedown/mouseup wasn't already triggered by browser
      sendControlEvent({
        type: "click",
        button: "right",
        x,
        y,
        monitorIndex: sessionMonitor,
      });
    }
  };

  // 마우스 휠 이벤트 핸들러 (Primary Session 게스트 -> 원격 호스트)
  const handleWheel = (e: React.WheelEvent) => {
    if (isHostRef.current) return;
    e.preventDefault();
    sendControlEvent({
      type: "wheel",
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      monitorIndex: sessionMonitor,
    });
  };

  // Remote Key Event Dispatcher (Routes to currently focused session in split view or active tab)
  const sendRemoteKeyEvent = (type: "keydown" | "keyup", key: string, code?: string) => {
    if (isHostRef.current) return;
    const keyToSend = key === " " ? "space" : key;
    const payload = {
      type,
      key: keyToSend,
      code: code || undefined,
      clientOS: /macintosh|mac os x/i.test(navigator.userAgent) ? "macos" : "windows",
    };

    const targetSessionId = layoutMode === "split"
      ? (focusedPane === "left" ? splitLeftTabId : splitRightTabId)
      : activeSessionTabId;

    if (targetSessionId === "session_primary" && isConnected) {
      sendControlEvent(payload);
    } else {
      const secCtrl = secondaryControllersRef.current.get(targetSessionId);
      if (secCtrl) {
        secCtrl.sendControl(payload);
      } else if (isConnected) {
        sendControlEvent(payload);
      }
    }
  };

  // Remote Preset Shortcut Dispatcher (e.g., Ctrl+Alt+Del, Win, Alt+Tab, Cmd+C, Cmd+V)
  const sendRemoteShortcut = (keys: string[]) => {
    if (isHostRef.current) return;
    const payload = { type: "shortcut", keys };
    const targetSessionId = layoutMode === "split"
      ? (focusedPane === "left" ? splitLeftTabId : splitRightTabId)
      : activeSessionTabId;

    if (targetSessionId === "session_primary" && isConnected) {
      sendControlEvent(payload);
    } else {
      const secCtrl = secondaryControllersRef.current.get(targetSessionId);
      if (secCtrl) {
        secCtrl.sendControl(payload);
      } else if (isConnected) {
        sendControlEvent(payload);
      }
    }
  };

  // Global Key Listener for Remote Control Session (Prevents focus drop & browser shortcut interception)
  useEffect(() => {
    const hasAnyActiveSession = isConnected || secondarySessions.length > 0;
    if (!hasAnyActiveSession || isHostMode) return;

    const onGlobalKeyDown = async (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      // 원격 제어 세션 중에는 단축키 충돌 및 브라우저 자체 키 가로채기(예: D, 단축키 등)를 완전 차단
      e.preventDefault();
      e.stopPropagation();

      const isHangulKey = e.key === "HangulMode" || e.code === "Lang2" || (e.key === "Alt" && e.code === "AltRight");

      // 📋 즉시 클립보드 선제 동기화 (Ctrl+V 시점에 로컬 Windows 클립보드를 원격 기기로 즉각 전송)
      if ((e.ctrlKey || e.metaKey) && (e.key === "v" || e.key === "V" || e.code === "KeyV")) {
        invoke<string>("get_clipboard_text")
          .then((currentText) => {
            if (currentText) {
              lastClipboardTextRef.current = currentText;
              sendControlEvent({ type: "clipboard-sync", text: currentText });
              socketRef.current?.emit("clipboard-sync", {
                targetRoom: sessionRoomId || myDeviceId,
                text: currentText,
              });
            }
          })
          .catch(() => {});
      }

      let keyToSend = e.key;
      let codeToSend = e.code;

      // 🍎 Mac 호스트 대상 키 변환 (Windows Ctrl -> Mac Command ⌘)
      if (isMacSession && !/macintosh|mac os x/i.test(navigator.userAgent)) {
        if (e.key === "Control" || e.code === "ControlLeft" || e.code === "ControlRight") {
          keyToSend = "Command";
          codeToSend = "MetaLeft";
        } else if (e.key === "Meta" || e.code === "MetaLeft" || e.code === "MetaRight") {
          keyToSend = "Control";
          codeToSend = "ControlLeft";
        }
      }

      if (isHangulKey) {
        keyToSend = "HangulMode";
        codeToSend = "Lang2";
      }

      activeKeysRef.current.add(codeToSend || keyToSend);
      sendRemoteKeyEvent("keydown", keyToSend, codeToSend);
    };

    const onGlobalKeyUp = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const isHangulKey = e.key === "HangulMode" || e.code === "Lang2" || (e.key === "Alt" && e.code === "AltRight");

      let keyToSend = e.key;
      let codeToSend = e.code;

      // 🍎 Mac 호스트 대상 키 변환 (Windows Ctrl -> Mac Command ⌘)
      if (isMacSession && !/macintosh|mac os x/i.test(navigator.userAgent)) {
        if (e.key === "Control" || e.code === "ControlLeft" || e.code === "ControlRight") {
          keyToSend = "Command";
          codeToSend = "MetaLeft";
        } else if (e.key === "Meta" || e.code === "MetaLeft" || e.code === "MetaRight") {
          keyToSend = "Control";
          codeToSend = "ControlLeft";
        }
      }

      if (isHangulKey) {
        keyToSend = "HangulMode";
        codeToSend = "Lang2";
      }

      activeKeysRef.current.delete(codeToSend || keyToSend);
      sendRemoteKeyEvent("keyup", keyToSend, codeToSend);
    };

    const onWindowBlur = () => {
      // Release any currently held modifier/regular keys to prevent sticky keys on the host
      if (activeKeysRef.current.size > 0) {
        activeKeysRef.current.forEach((k) => {
          sendRemoteKeyEvent("keyup", k, k);
        });
        activeKeysRef.current.clear();
      }
    };

    const onGlobalMouseUp = (e: MouseEvent) => {
      setGuestCursor((prev) => ({ ...prev, clicking: false }));
      const buttonName = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
      sendControlEvent({
        type: "mouseup",
        button: buttonName,
        monitorIndex: sessionMonitor,
      });
    };

    window.addEventListener("keydown", onGlobalKeyDown, { capture: true });
    window.addEventListener("keyup", onGlobalKeyUp, { capture: true });
    window.addEventListener("mouseup", onGlobalMouseUp);
    window.addEventListener("blur", onWindowBlur);

    return () => {
      window.removeEventListener("keydown", onGlobalKeyDown, { capture: true });
      window.removeEventListener("keyup", onGlobalKeyUp, { capture: true });
      window.removeEventListener("mouseup", onGlobalMouseUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [isConnected, isHostMode, sessionRoomId, sessionMonitor, isMacSession]);

  // Change Remote Quality Preset
  const applyQualityPreset = (quality: number, fps: number) => {
    setSessionQuality(quality);
    setSessionFps(fps);
    socketRef.current?.emit("quality-change", {
      targetRoom: sessionRoomId,
      fps,
      quality,
    });
  };

  // ⚡ 2중 분할 화면 전환 시 호스트 스트림 해상도 및 FPS 자동 적응 (Adaptive Split Resolution)
  useEffect(() => {
    if (layoutMode === "split") {
      // 2분할 모드 진입 시: 화면 폭 축소에 맞춰 대역폭 및 듀얼 디코딩 부하를 줄이기 위해 720p/30fps(quality 65)로 자동 적응
      if (isConnected && !isHostMode) {
        applyQualityPreset(65, 30);
      }
      secondaryControllersRef.current.forEach((ctrl) => {
        ctrl.sendControl({ type: "change-quality", quality: 65, fps: 30 });
      });
    } else {
      // 단일 화면 모드 복귀 시: 원본 1080p Ultra 60fps(quality 95)로 자동 복원
      if (isConnected && !isHostMode) {
        applyQualityPreset(95, 60);
      }
      secondaryControllersRef.current.forEach((ctrl) => {
        ctrl.sendControl({ type: "change-quality", quality: 95, fps: 60 });
      });
    }
  }, [layoutMode, isConnected, isHostMode]);

  // Switch Remote Monitor
  const switchRemoteMonitor = (newIndex: number) => {
    setSessionMonitor(newIndex);
    sendControlEvent({
      type: "switch-monitor",
      monitorIndex: newIndex,
    });
  };

  // Toggle Host Privacy Black Screen (Curtain Mode)
  const toggleBlackScreen = (enable: boolean) => {
    setIsBlackScreen(enable);
    sendControlEvent({
      type: "toggle-blackscreen",
      enabled: enable,
    });
  };

  // Fullscreen Toggle
  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      videoContainerRef.current?.requestFullscreen().catch((err) => console.error(err));
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch((err) => console.error(err));
      setIsFullscreen(false);
    }
  };

  // Copy to Clipboard Helper
  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedNotification(true);
    setTimeout(() => setCopiedNotification(false), 2000);
  };

  return (
    <div className="container synclink-app-root">
      {/* 프라이버시 블랙스크린 (호스트 커튼 모드) 오버레이 */}
      {isPrivacyCover && isHostMode && (
        <div className="privacy-cover-overlay">
          <Shield size={64} color="#10b981" />
          <h2 style={{ fontSize: "1.6rem", margin: 0, fontWeight: 700 }}>🔒 프라이버시 보호 모드 동작 중</h2>
          <p style={{ color: "#94a3b8", margin: 0, fontSize: "1rem" }}>
            원격 사용자가 접속하여 현장 모니터 화면을 안전하게 보호하고 있어요.
          </p>
        </div>
      )}

      {/* macOS 권한 경고 배너 */}
      {!permissionGranted && (
        <div className="alert-banner">
          <span>⚠️ 원격 제어 및 화면 캡처 권한이 필요해요. (권한 부여 후 <strong>Cmd+Q로 앱을 재시작</strong>해야 적용됩니다)</span>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              onClick={() => invoke("open_permission_settings", { permissionType: "accessibility" })}
              style={{ padding: "6px 12px", borderRadius: "6px", border: "none", background: "white", color: "#ef4444", fontWeight: "bold", cursor: "pointer" }}
            >
              제어 권한 ⚙️
            </button>
            <button
              onClick={() => invoke("open_permission_settings", { permissionType: "screen" })}
              style={{ padding: "6px 12px", borderRadius: "6px", border: "none", background: "white", color: "#ef4444", fontWeight: "bold", cursor: "pointer" }}
            >
              화면 기록 📷
            </button>
            <button
              onClick={() => invoke("open_permission_settings", { permissionType: "network" })}
              style={{ padding: "6px 12px", borderRadius: "6px", border: "none", background: "white", color: "#ef4444", fontWeight: "bold", cursor: "pointer" }}
            >
              로컬 네트워크 🌐
            </button>
          </div>
        </div>
      )}

      {/* Background Frame Capture Canvas - rendered at top layer with hardware acceleration to prevent macOS WebKit from throttling captureStream */}
      <canvas
        ref={captureCanvasRef}
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          pointerEvents: "none",
          opacity: 0.01,
          zIndex: 9999,
          transform: "translateZ(0)",
          willChange: "contents",
        }}
      />

      {/* ─────────────────── MULTI-SESSION TABS & VIEWPORT PIPELINE ─────────────────── */}
      {(() => {
        const dashboardView = (
          <div className="main-layout" style={layoutMode === "split" ? { minWidth: "auto", overflow: "auto" } : undefined}>
          {/* 사이드바 네비게이션 */}
          <div className="sidebar">
            <div className="brand-section">
              <img
                src={theme === "light" ? "/assets/synclink_logo_light.svg" : "/assets/synclink_logo_dark.svg"}
                alt="SyncLink Logo"
                style={{
                  width: "40px",
                  height: "40px",
                  borderRadius: "10px",
                  boxShadow: "0 0 15px rgba(37, 99, 235, 0.35)",
                  border: "1px solid rgba(37, 99, 235, 0.4)",
                  objectFit: "cover",
                }}
              />
              <div>
                <h2 className="brand-title">SyncLink</h2>
                <span className="brand-badge" style={{ background: "rgba(16, 185, 129, 0.15)", color: "#10b981", border: "1px solid rgba(16, 185, 129, 0.4)" }}>
                  COMMUNITY
                </span>
              </div>
            </div>

            <div className="nav-menu">
              <button className={`nav-item ${activeTab === "connect" ? "active" : ""}`} onClick={() => setActiveTab("connect")}>
                <Cast size={18} />
                <span>원격 접속 (Connect)</span>
              </button>
              <button className={`nav-item ${activeTab === "host" ? "active" : ""}`} onClick={() => setActiveTab("host")}>
                <Laptop size={18} />
                <span>내 PC 호스팅 (Host)</span>
              </button>
              <button className={`nav-item ${activeTab === "devices" ? "active" : ""}`} onClick={() => setActiveTab("devices")}>
                <BookOpen size={18} />
                <span>기기 주소록 ({savedDevices.length})</span>
              </button>
              <button className={`nav-item ${activeTab === "settings" ? "active" : ""}`} onClick={() => setActiveTab("settings")}>
                <SettingsIcon size={18} />
                <span>설정 (Settings)</span>
              </button>

              {/* 새 세션 탭 열기 버튼 */}
              <div style={{ marginTop: "12px", paddingTop: "10px", borderTop: "1px solid rgba(255, 255, 255, 0.08)" }}>
                <button
                  type="button"
                  className="nav-item"
                  style={{
                    background: "rgba(37, 99, 235, 0.12)",
                    border: "1px dashed rgba(37, 99, 235, 0.4)",
                    color: "var(--primary)",
                    justifyContent: "flex-start",
                  }}
                  onClick={handleNewConnectionRequest}
                  title="새 세션 연결 탭을 추가하여 여러 대의 PC를 탭/분할 뷰로 동시에 제어합니다 (단축키: Ctrl+T)"
                >
                  <Plus size={18} />
                  <span>새 세션 탭 (Ctrl+T)</span>
                </button>

                <button
                  type="button"
                  className="nav-item"
                  style={{
                    background: "rgba(168, 85, 247, 0.12)",
                    border: "1px solid rgba(168, 85, 247, 0.35)",
                    color: "#d8b4fe",
                    justifyContent: "flex-start",
                    marginTop: "6px",
                  }}
                  onClick={() => openAiAssistant()}
                  title="AI 스마트 클립보드 도우미 열기 (단축키: Ctrl+Space)"
                >
                  <Sparkles size={18} color="#c084fc" />
                  <span style={{ fontWeight: 600 }}>AI 클립보드 (Ctrl+Space)</span>
                </button>

                <button
                  type="button"
                  className="nav-item"
                  style={{
                    background: "rgba(56, 189, 248, 0.1)",
                    border: "1px solid rgba(56, 189, 248, 0.3)",
                    color: "#7dd3fc",
                    justifyContent: "flex-start",
                    marginTop: "6px",
                  }}
                  onClick={() => setIsGuideModalOpen(true)}
                  title="SyncLink 초기 사용법 및 기능 가이드 열기"
                >
                  <HelpCircle size={18} color="#38bdf8" />
                  <span style={{ fontWeight: 600 }}>사용 가이드</span>
                </button>
              </div>
            </div>

            <div className="sidebar-footer">
              <div className="server-status">
                <div className={`status-dot-sm ${isServerConnected ? "online" : "offline"}`} />
                <span>{isServerConnected ? "시그널링 서버 연결됨" : "시그널링 서버 오프라인"}</span>
              </div>

              <button
                type="button"
                onClick={async () => {
                  try {
                    await invoke("exit_app");
                  } catch {
                    try {
                      await invoke("close_window");
                    } catch {
                      const appWindow = getCurrentWebviewWindow();
                      appWindow.destroy().catch(() => {});
                    }
                  }
                }}
                className="nav-item"
                style={{
                  width: "100%",
                  marginTop: "8px",
                  padding: "7px 10px",
                  fontSize: "0.8rem",
                  color: "#f87171",
                  background: "rgba(239, 68, 68, 0.08)",
                  border: "1px solid rgba(239, 68, 68, 0.2)",
                  borderRadius: "8px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "6px",
                  cursor: "pointer",
                }}
                title="SyncLink 애플리케이션을 완전히 종료합니다"
              >
                <Power size={13} />
                <span>앱 종료</span>
              </button>
            </div>
          </div>

          {/* 메인 컨텐츠 영역 */}
          <div className="content-area">
            {/* 탭 1: 원격 접속 (Connect) */}
            {activeTab === "connect" && (
              <div>
                <div className="content-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
                  <div>
                    <h1 className="content-title">원격 데스크톱 접속</h1>
                    <p className="content-subtitle">접속할 컴퓨터의 9자리 기기 ID와 PIN 비밀번호를 입력해 주세요.</p>
                  </div>
                  <div style={{ display: "flex", gap: "8px", flexShrink: 0, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-main"
                      style={{
                        padding: "8px 14px",
                        fontSize: "0.85rem",
                        gap: "6px",
                        background: "rgba(56, 189, 248, 0.12)",
                        borderColor: "rgba(56, 189, 248, 0.35)",
                        color: "#7dd3fc",
                      }}
                      onClick={() => setIsGuideModalOpen(true)}
                      title="SyncLink 초기 사용법 및 기능 가이드 열기"
                    >
                      <HelpCircle size={15} color="#38bdf8" />
                      <span style={{ fontWeight: 600 }}>사용 가이드</span>
                    </button>
                    <button
                      type="button"
                      className="btn-main"
                      style={{
                        padding: "8px 14px",
                        fontSize: "0.85rem",
                        gap: "6px",
                        background: "rgba(168, 85, 247, 0.15)",
                        borderColor: "rgba(168, 85, 247, 0.4)",
                        color: "#d8b4fe",
                      }}
                      onClick={() => openAiAssistant()}
                      title="클립보드 텍스트 에러 분석, 코드 변환, 번역 도우미 (단축키: Ctrl+Space)"
                    >
                      <Sparkles size={15} color="#c084fc" />
                      <span style={{ fontWeight: 600 }}>AI 클립보드</span>
                    </button>
                    <button
                      type="button"
                      className="btn-main"
                      style={{ padding: "8px 14px", fontSize: "0.85rem", gap: "6px" }}
                      onClick={handleNewConnectionRequest}
                      title="새 세션 연결 탭을 열어 여러 대의 PC를 탭/분할 화면으로 동시에 원격 제어합니다 (단축키: Ctrl+T)"
                    >
                      <Plus size={15} />
                      <span>+ 새 세션 탭</span>
                    </button>
                  </div>
                </div>

                {/* 🦄 공식 마스코트 싱키(Synci) 웰컴 배너 */}
                <div
                  className="synci-welcome-banner"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "16px",
                    background: "var(--card-bg)",
                    border: "1px solid var(--card-border)",
                    borderRadius: "8px",
                    padding: "14px 18px",
                    marginBottom: "20px",
                    position: "relative",
                    boxShadow: "var(--shadow-lg)",
                  }}
                >
                  <img
                    src="/synclink_unicorn.png"
                    alt="SyncLink Mascot"
                    style={{
                      width: "52px",
                      height: "52px",
                      borderRadius: "8px",
                      objectFit: "cover",
                      border: "1px solid var(--card-border)",
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "0.95rem", fontWeight: 700, color: "var(--text-main)" }}>
                        SyncLink 엔터프라이즈 원격 데스크톱
                      </span>
                      <span
                        style={{
                          fontSize: "0.68rem",
                          fontWeight: 600,
                          padding: "2px 6px",
                          borderRadius: "4px",
                          background: "rgba(37, 99, 235, 0.15)",
                          color: "var(--primary)",
                          border: "1px solid rgba(37, 99, 235, 0.3)",
                        }}
                      >
                        P2P 60FPS Low-Latency
                      </span>
                    </div>
                    <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--text-muted)", lineHeight: 1.45 }}>
                      단일 원격 제어뿐만 아니라 <strong>2중 분할 화면(Ctrl+\)</strong>, <strong>KVM Flow</strong>, <strong>AI 클립보드 도우미(Ctrl+Space)</strong>를 지원합니다.
                    </p>
                  </div>
                </div>

                <div className="card-grid">
                  {/* 접속 입력 카드 */}
                  <div className="glass-card">
                    <div className="card-title-row">
                      <h3 className="card-title">
                        <Monitor size={20} color="var(--primary)" />
                        새 세션 연결하기
                      </h3>
                    </div>

                    {/* 동작 모드 선택기 */}
                    <div className="mode-selector-pill-group">
                      <button
                        type="button"
                        className={`mode-pill ${flowMode === "screen" ? "active" : ""}`}
                        onClick={() => handleSetFlowMode("screen")}
                      >
                        <Monitor size={16} />
                        <span>화면 제어</span>
                      </button>
                      <button
                        type="button"
                        className={`mode-pill ${flowMode === "flow" ? "active" : ""}`}
                        onClick={() => handleSetFlowMode("flow")}
                      >
                        <Activity size={16} />
                        <span>SyncLink Flow (가상 KVM)</span>
                      </button>
                    </div>

                    {/* Flow 모드 전용 모니터 배치 방향 설정 */}
                    {flowMode === "flow" && (
                      <div className="flow-settings-box">
                        <div className="flow-settings-title">
                          <span>상대 PC 모니터 위치 (마우스 넘길 방향)</span>
                        </div>
                        <div className="flow-direction-grid">
                          <button
                            type="button"
                            className={`flow-dir-btn ${flowDirection === "left" ? "active" : ""}`}
                            onClick={() => handleSetFlowDirection("left")}
                          >
                            ⬅️ 왼쪽
                          </button>
                          <button
                            type="button"
                            className={`flow-dir-btn ${flowDirection === "right" ? "active" : ""}`}
                            onClick={() => handleSetFlowDirection("right")}
                          >
                            ➡️ 오른쪽
                          </button>
                          <button
                            type="button"
                            className={`flow-dir-btn ${flowDirection === "top" ? "active" : ""}`}
                            onClick={() => handleSetFlowDirection("top")}
                          >
                            ⬆️ 위쪽
                          </button>
                          <button
                            type="button"
                            className={`flow-dir-btn ${flowDirection === "bottom" ? "active" : ""}`}
                            onClick={() => handleSetFlowDirection("bottom")}
                          >
                            ⬇️ 아래쪽
                          </button>
                        </div>

                        <div className="flow-visual-preview">
                          {flowDirection === "left" && (
                            <div className="preview-row">
                              <div className="preview-screen remote">💻 상대 PC</div>
                              <div className="preview-arrow">⬅️</div>
                              <div className="preview-screen local">💻 내 PC</div>
                            </div>
                          )}
                          {flowDirection === "right" && (
                            <div className="preview-row">
                              <div className="preview-screen local">💻 내 PC</div>
                              <div className="preview-arrow">➡️</div>
                              <div className="preview-screen remote">💻 상대 PC</div>
                            </div>
                          )}
                          {flowDirection === "top" && (
                            <div className="preview-col">
                              <div className="preview-screen remote">💻 상대 PC</div>
                              <div className="preview-arrow">⬆️</div>
                              <div className="preview-screen local">💻 내 PC</div>
                            </div>
                          )}
                          {flowDirection === "bottom" && (
                            <div className="preview-col">
                              <div className="preview-screen local">💻 내 PC</div>
                              <div className="preview-arrow">⬇️</div>
                              <div className="preview-screen remote">💻 상대 PC</div>
                            </div>
                          )}
                        </div>

                        <div className="flow-conditions-guide">
                          <div className="guide-header">
                            <Zap size={15} />
                            <span>SyncLink Flow (가상 KVM) 동작 조건 및 안내</span>
                          </div>
                          <div className="guide-body">
                            <div className="guide-item">
                              <span className="guide-num">1</span>
                              <div>
                                <strong>물리적 모니터 나란히 배치</strong>
                                <p>두 컴퓨터가 한 책상 위에 나란히 있을 때, 설정한 모니터 방향 끝으로 마우스를 밀면 커서가 상대 화면으로 즉시 넘어갑니다.</p>
                              </div>
                            </div>
                            <div className="guide-item">
                              <span className="guide-num">2</span>
                              <div>
                                <strong>권장 기기 역할 (현재 버전)</strong>
                                <p>
                                  <span className="guide-tag win">조작할 PC</span> <strong>Windows</strong> (마우스/키보드가 연결된 메인 PC)<br />
                                  <span className="guide-tag remote">대상 PC</span> <strong>Windows 또는 macOS</strong> (원격 조작받는 PC)
                                </p>
                              </div>
                            </div>
                            <div className="guide-item">
                              <span className="guide-num">3</span>
                              <div>
                                <strong>macOS 대상 PC 필수 권한</strong>
                                <p>조작받는 PC가 Mac인 경우 <em>시스템 설정 &gt; 개인정보 보호 및 보안 &gt; 손쉬운 사용</em> 권한이 켜져 있어야 입력이 동작합니다.</p>
                              </div>
                            </div>
                            <div className="guide-item">
                              <span className="guide-num">4</span>
                              <div>
                                <strong>비상 탈출 핫키 (Fail-Safe)</strong>
                                <p>상대 PC 조작 중 언제든 <strong>Esc 키</strong>를 누르면 즉시 내 PC로 제어권이 안전하게 복귀됩니다.</p>
                              </div>
                            </div>
                          </div>
                        </div>

                        <p className="flow-tip-text" style={{ marginTop: "10px" }}>
                          💡 화면 경계 끝으로 마우스를 밀면 상대 PC로 마우스와 키보드가 즉시 넘어갑니다. (비상 탈출: <strong>Esc 키</strong>)
                        </p>
                      </div>
                    )}

                    {authError && (
                      <div style={{ padding: "10px 14px", background: "rgba(239, 68, 68, 0.15)", border: "1px solid rgba(239, 68, 68, 0.3)", borderRadius: "10px", color: "#fca5a5", fontSize: "0.85rem" }}>
                        ⚠️ {authError}
                      </div>
                    )}

                    <div className="input-field-group">
                      <label className="input-label">기기 ID (9자리)</label>
                      <div className="custom-input-wrapper">
                        <Hash className="input-icon-left" size={18} />
                        <input
                          className="custom-input large-id mono"
                          placeholder="000 000 000"
                          value={formatDeviceId(targetId)}
                          onChange={(e) => setTargetId(e.target.value.replace(/\s+/g, ""))}
                          maxLength={11}
                        />
                      </div>
                    </div>

                    <div className="input-field-group">
                      <label className="input-label">무인 접속 PIN / 비밀번호</label>
                      <div className="custom-input-wrapper">
                        <Key className="input-icon-left" size={18} />
                        <input
                          className="custom-input mono"
                          type="password"
                          placeholder="••••••"
                          value={targetPin}
                          onChange={(e) => setTargetPin(e.target.value)}
                        />
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "4px" }}>
                      <input
                        type="checkbox"
                        id="saveDevice"
                        checked={saveToBookAfterConnect}
                        onChange={(e) => setSaveToBookAfterConnect(e.target.checked)}
                        style={{ accentColor: "var(--primary)" }}
                      />
                      <label htmlFor="saveDevice" style={{ fontSize: "0.85rem", color: "var(--text-muted)", cursor: "pointer" }}>
                        접속 성공 시 주소록에 자동으로 저장해요
                      </label>
                    </div>

                    <button
                      className="btn-main btn-primary-glow"
                      onClick={() => connectToDevice(targetId, targetPin)}
                      disabled={isConnecting || !isServerConnected}
                    >
                      {isConnecting ? (
                        <>
                          <Activity className="animate-spin" size={18} />
                          <span>연결하는 중이에요...</span>
                        </>
                      ) : (
                        <>
                          <Play size={18} />
                          <span>원격 접속 시작하기</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* 최근 접속 기기 카드 */}
                  <div className="glass-card">
                    <div className="card-title-row">
                      <h3 className="card-title">
                        <Laptop size={20} color="#818cf8" />
                        최근 접속 기기
                      </h3>
                    </div>

                    {recentDevices.length === 0 ? (
                      <div style={{ color: "var(--text-dim)", textAlign: "center", padding: "40px 0", fontSize: "0.9rem" }}>
                        최근 접속한 기기 기록이 없어요.
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                        {recentDevices.map((dev) => (
                          <div key={dev.id} className="device-card">
                            <div className="device-info-left">
                              <div className="device-icon-box">
                                <Monitor size={20} />
                              </div>
                              <div>
                                <h4 className="device-name">{dev.name || `PC ${formatDeviceId(dev.id)}`}</h4>
                                <span className="device-id-tag mono">{formatDeviceId(dev.id)}</span>
                              </div>
                            </div>
                            <button
                              className="btn-main btn-secondary-dark"
                              style={{ padding: "8px 14px", fontSize: "0.85rem" }}
                              onClick={() => {
                                setTargetId(dev.id);
                                if (dev.pin) setTargetPin(dev.pin);
                                connectToDevice(dev.id, dev.pin || targetPin);
                              }}
                            >
                              접속
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 탭 2: 내 PC 호스팅 (Host) */}
            {activeTab === "host" && (
              <div>
                <div className="content-header">
                  <h1 className="content-title">내 PC 호스팅 및 무인 접속 설정</h1>
                  <p className="content-subtitle">이 PC를 외부에서 원격 제어할 수 있도록 고정 ID와 PIN을 설정해요.</p>
                </div>

                <div className="card-grid">
                  <div className="glass-card">
                    <div className="card-title-row">
                      <h3 className="card-title">
                        <Shield size={20} color="#34d399" />
                        내 호스트 기기 정보
                      </h3>
                      {isHostingActive ? (
                        <span style={{ fontSize: "0.75rem", background: "rgba(239, 68, 68, 0.2)", color: "#f87171", padding: "4px 8px", borderRadius: "6px", fontWeight: "bold" }}>
                          ● 실시간 화면 송출 중
                        </span>
                      ) : autoHostStandby && isServerConnected ? (
                        <span style={{ fontSize: "0.75rem", background: "rgba(16, 185, 129, 0.2)", color: "#34d399", padding: "4px 8px", borderRadius: "6px", fontWeight: "bold" }}>
                          ● 무인 접속 대기 중
                        </span>
                      ) : (
                        <span style={{ fontSize: "0.75rem", background: "rgba(148, 163, 184, 0.2)", color: "#94a3b8", padding: "4px 8px", borderRadius: "6px", fontWeight: "bold" }}>
                          ○ 수동 모드
                        </span>
                      )}
                    </div>

                    {/* 무인 자동 대기 설정 스위치 */}
                    <div style={{
                      background: autoHostStandby ? "rgba(16, 185, 129, 0.08)" : "rgba(255, 255, 255, 0.03)",
                      border: autoHostStandby ? "1px solid rgba(16, 185, 129, 0.3)" : "1px solid var(--card-border)",
                      borderRadius: "10px",
                      padding: "12px 14px",
                      marginBottom: "14px",
                      display: "flex",
                      alignItems: "flex-start",
                      justifyContent: "space-between",
                      gap: "12px",
                      transition: "all 0.2s ease",
                    }}>
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "4px" }}>
                          <span style={{ fontSize: "0.9rem", fontWeight: 700, color: autoHostStandby ? "var(--success)" : "var(--text-main)" }}>
                            무인 원격 접속 상시 대기 (Auto Standby)
                          </span>
                        </div>
                        <p style={{ margin: 0, fontSize: "0.78rem", color: "var(--text-muted)", lineHeight: 1.4 }}>
                          앱이 실행 중이면 [호스팅 시작] 버튼을 누르지 않아도 사전에 등록된 ID/PIN으로 외부에서 즉시 접속할 수 있어요.
                          <br />
                          <span style={{ color: "#38bdf8" }}>* 게스트가 접속하기 전까지 화면 캡처는 대기 상태로 유지되어 CPU와 배터리를 소모하지 않습니다.</span>
                        </p>
                      </div>
                      <label style={{ position: "relative", display: "inline-block", width: "42px", height: "24px", flexShrink: 0, cursor: "pointer", marginTop: "2px" }}>
                        <input
                          type="checkbox"
                          checked={autoHostStandby}
                          onChange={(e) => setAutoHostStandby(e.target.checked)}
                          style={{ opacity: 0, width: 0, height: 0 }}
                        />
                        <span style={{
                          position: "absolute",
                          cursor: "pointer",
                          top: 0, left: 0, right: 0, bottom: 0,
                          backgroundColor: autoHostStandby ? "#10b981" : "#475569",
                          transition: ".3s",
                          borderRadius: "24px",
                        }}>
                          <span style={{
                            position: "absolute",
                            content: '""',
                            height: "18px",
                            width: "18px",
                            left: autoHostStandby ? "20px" : "3px",
                            bottom: "3px",
                            backgroundColor: "white",
                            transition: ".3s",
                            borderRadius: "50%",
                          }} />
                        </span>
                      </label>
                    </div>

                    <div className="input-field-group">
                      <label className="input-label">내 기기 ID (외부 공유용)</label>
                      <div className="custom-input-wrapper">
                        <Hash className="input-icon-left" size={18} />
                        <input className="custom-input large-id mono" value={formatDeviceId(myDeviceId)} readOnly />
                        <button
                          className="btn-icon-only"
                          style={{ position: "absolute", right: "8px" }}
                          onClick={() => copyToClipboard(myDeviceId)}
                          title="기기 ID 복사"
                        >
                          {copiedNotification ? <Check size={16} color="#34d399" /> : <Copy size={16} />}
                        </button>
                      </div>
                    </div>

                    <div className="input-field-group">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                        <label className="input-label" style={{ margin: 0 }}>내 컴퓨터 이름</label>
                        <button
                          type="button"
                          style={{
                            fontSize: "0.72rem",
                            color: "var(--primary)",
                            background: "none",
                            border: "none",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            gap: "3px",
                            padding: "0 2px",
                          }}
                          onClick={async () => {
                            try {
                              const name = await invoke<string>("get_device_name");
                              if (name) {
                                setMyDeviceName(name);
                                localStorage.setItem("synclink_devicename", name);
                              }
                            } catch {}
                          }}
                          title="OS의 실제 기기 이름으로 다시 가져옵니다"
                        >
                          <RefreshCw size={11} />
                          <span>OS 기기 이름 불러오기</span>
                        </button>
                      </div>
                      <div className="custom-input-wrapper">
                        <Laptop className="input-icon-left" size={18} />
                        <input
                          className="custom-input"
                          value={myDeviceName}
                          onChange={(e) => setMyDeviceName(e.target.value)}
                          placeholder="OS 컴퓨터 이름"
                        />
                      </div>
                    </div>

                    <div className="input-field-group">
                      <label className="input-label">무인 접속 고정 PIN (비밀번호)</label>
                      <div className="custom-input-wrapper">
                        <Lock className="input-icon-left" size={18} />
                        <input
                          className="custom-input mono"
                          value={myPin}
                          onChange={(e) => setMyPin(e.target.value)}
                          placeholder="접속 비밀번호 설정"
                        />
                      </div>
                    </div>

                    <div style={{ padding: "12px 14px", background: "rgba(255, 255, 255, 0.03)", borderRadius: "10px", border: "1px solid var(--card-border)", fontSize: "0.85rem", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "10px" }}>
                      <Monitor size={18} color="var(--primary)" />
                      <span>원격 접속 시 주 모니터가 자동으로 공유되며, 세션 중 모니터를 자유롭게 전환할 수 있습니다.</span>
                    </div>

                    {!isHostingActive ? (
                      <button className="btn-main btn-primary-glow" onClick={startHosting} disabled={!isServerConnected}>
                        <Play size={18} />
                        <span>수동 화면 송출 즉시 시작</span>
                      </button>
                    ) : (
                      <button className="btn-main btn-danger-soft" onClick={stopHosting}>
                        <Square size={18} />
                        <span>화면 송출 중지하기</span>
                      </button>
                    )}
                  </div>

                  {/* 호스팅 상태 레이더 카드 */}
                  <div className="glass-card" style={{ alignItems: "center", justifyContent: "center" }}>
                    {isHostingActive ? (
                      <div className="host-active-box" style={{ width: "100%" }}>
                        <div className="radar-wrapper">
                          <div className="radar-pulse" />
                          <div className="radar-core">
                            <Cast size={32} />
                          </div>
                        </div>
                        <div style={{ textAlign: "center" }}>
                          <h3 style={{ margin: "0 0 6px 0", fontSize: "1.3rem", color: "#f87171" }}>실시간 화면 송출 중</h3>
                          <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", margin: 0 }}>
                            게스트가 연결되어 화면과 마우스/키보드가 실시간 동기화되고 있어요.
                          </p>
                        </div>
                      </div>
                    ) : autoHostStandby && isServerConnected ? (
                      <div className="host-active-box" style={{ width: "100%" }}>
                        <div className="radar-wrapper">
                          <div className="radar-core" style={{ background: "rgba(16, 185, 129, 0.15)", borderColor: "rgba(16, 185, 129, 0.3)" }}>
                            <Shield size={28} color="var(--success)" />
                          </div>
                        </div>
                        <div style={{ textAlign: "center" }}>
                          <h3 style={{ margin: "0 0 6px 0", fontSize: "1.2rem", color: "var(--success)" }}>무인 접속 대기 중</h3>
                          <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", margin: "0 0 8px 0" }}>
                            외부에서 ID <b>{formatDeviceId(myDeviceId)}</b> 와 PIN으로 언제든 바로 접속할 수 있어요.
                          </p>
                          <span style={{ fontSize: "0.8rem", color: "var(--text-dim)" }}>
                            (접속 전에는 화면 캡처가 정지되어 있어 CPU/배터리 소모 0%)
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div style={{ textAlign: "center", padding: "40px 20px", color: "var(--text-dim)" }}>
                        <Laptop size={48} style={{ opacity: 0.3, marginBottom: "12px" }} />
                        <p style={{ margin: 0 }}>무인 접속 대기를 켜거나 호스팅을 시작하면 외부 접속을 수신해요.</p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 탭 3: 기기 주소록 (Address Book) */}
            {activeTab === "devices" && (
              <div>
                <div className="content-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <h1 className="content-title">기기 주소록</h1>
                    <p className="content-subtitle">자주 접속하는 원격 컴퓨터를 등록하고 한 번에 연결해 보세요.</p>
                  </div>
                  <button className="btn-main btn-primary-glow" style={{ padding: "10px 16px" }} onClick={() => setShowAddModal(true)}>
                    <Plus size={18} />
                    <span>새 기기 추가</span>
                  </button>
                </div>

                {savedDevices.length === 0 ? (
                  <div className="glass-card" style={{ textAlign: "center", padding: "60px 20px" }}>
                    <BookOpen size={48} style={{ opacity: 0.2, margin: "0 auto 16px auto" }} />
                    <h3 style={{ margin: "0 0 8px 0" }}>등록된 기기가 없어요</h3>
                    <p style={{ color: "var(--text-muted)", margin: 0, fontSize: "0.9rem" }}>
                      [새 기기 추가] 버튼을 눌러 자주 쓰는 컴퓨터를 등록해 보세요.
                    </p>
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                    {savedDevices.map((dev) => (
                      <div key={dev.id} className="device-card">
                        <div className="device-info-left">
                          <div className="device-icon-box">
                            <Laptop size={22} />
                          </div>
                          <div>
                            {editingDeviceId === dev.id ? (
                              <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "4px" }}>
                                <input
                                  className="custom-input"
                                  style={{
                                    padding: "4px 8px",
                                    fontSize: "0.9rem",
                                    fontWeight: 700,
                                    borderRadius: "6px",
                                    width: "170px",
                                    border: "1px solid var(--primary)",
                                    background: "rgba(0,0,0,0.5)",
                                    color: "var(--text-main)",
                                  }}
                                  value={editingDeviceName}
                                  onChange={(e) => setEditingDeviceName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      updateSavedDeviceName(dev.id, editingDeviceName);
                                      setEditingDeviceId(null);
                                    } else if (e.key === "Escape") {
                                      setEditingDeviceId(null);
                                    }
                                  }}
                                  autoFocus
                                />
                                <button
                                  className="btn-icon-only"
                                  style={{ padding: "4px" }}
                                  onClick={() => {
                                    updateSavedDeviceName(dev.id, editingDeviceName);
                                    setEditingDeviceId(null);
                                  }}
                                  title="이름 저장"
                                >
                                  <Check size={16} color="#34d399" />
                                </button>
                                <button
                                  className="btn-icon-only"
                                  style={{ padding: "4px" }}
                                  onClick={() => setEditingDeviceId(null)}
                                  title="취소"
                                >
                                  <X size={16} color="#94a3b8" />
                                </button>
                              </div>
                            ) : (
                              <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "2px" }}>
                                <h4 className="device-name" style={{ margin: 0 }}>{dev.name}</h4>
                                <button
                                  className="btn-icon-only"
                                  style={{ padding: "2px 4px", opacity: 0.7, cursor: "pointer" }}
                                  onClick={() => {
                                    setEditingDeviceId(dev.id);
                                    setEditingDeviceName(dev.name);
                                  }}
                                  title="기기 이름 변경하기"
                                >
                                  <Edit2 size={13} color="var(--primary)" />
                                </button>
                              </div>
                            )}
                            <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
                              <span className="device-id-tag mono">{formatDeviceId(dev.id)}</span>
                              {dev.memo && <span style={{ fontSize: "0.75rem", color: "var(--text-dim)" }}>• {dev.memo}</span>}
                            </div>
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: "8px" }}>
                          <button
                            className="btn-main btn-primary-glow"
                            style={{ padding: "8px 16px", fontSize: "0.85rem" }}
                            onClick={() => {
                              setTargetId(dev.id);
                              if (dev.pin) setTargetPin(dev.pin);
                              connectToDevice(dev.id, dev.pin || "");
                            }}
                          >
                            <Play size={14} />
                            <span>연결</span>
                          </button>
                          <button className="btn-icon-only" onClick={() => removeSavedDevice(dev.id)} title="기기 삭제">
                            <Trash2 size={16} color="#fca5a5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 탭 4: 설정 (Settings) */}
            {activeTab === "settings" && (
              <div>
                <div className="content-header">
                  <h1 className="content-title">시스템 설정</h1>
                  <p className="content-subtitle">시그널링 서버 주소와 클립보드 동기화 옵션을 관리해요.</p>
                </div>

                <div className="glass-card" style={{ maxWidth: "600px" }}>
                  <div className="input-field-group">
                    <label className="input-label">시그널링 서버 주소 (Signaling Server URL)</label>
                    <div className="custom-input-wrapper">
                      <Wifi className="input-icon-left" size={18} />
                      <input
                        className="custom-input mono"
                        value={showServerUrl ? serverUrl : maskServerUrl(serverUrl)}
                        onChange={(e) => setServerUrl(e.target.value)}
                        onFocus={() => setShowServerUrl(true)}
                        onBlur={() => setShowServerUrl(false)}
                      />
                      <button
                        type="button"
                        className="btn-icon-only"
                        style={{ position: "absolute", right: "8px" }}
                        onClick={() => setShowServerUrl(!showServerUrl)}
                        title={showServerUrl ? "IP 주소 마스킹하기" : "실제 IP 주소 보기"}
                      >
                        {showServerUrl ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: "8px", marginTop: "4px", flexWrap: "wrap" }}>
                      <button
                        className="btn-main btn-secondary-dark"
                        style={{ padding: "6px 12px", fontSize: "0.8rem", color: "#38bdf8", borderColor: "rgba(56, 189, 248, 0.4)" }}
                        onClick={() => handleTestServerConnection()}
                        disabled={serverTestResult.status === "testing"}
                      >
                        {serverTestResult.status === "testing" ? (
                          <>
                            <RefreshCw size={13} className="spin" style={{ marginRight: "4px" }} />
                            연결 확인 중...
                          </>
                        ) : (
                          <>
                            <Zap size={13} style={{ marginRight: "4px" }} />
                            서버 연결 테스트
                          </>
                        )}
                      </button>
                      <button
                        className="btn-main btn-secondary-dark"
                        style={{ padding: "6px 12px", fontSize: "0.8rem" }}
                        onClick={() => {
                          setServerUrl("http://localhost:5963");
                          localStorage.setItem("synclink_server_url", "http://localhost:5963");
                        }}
                      >
                        로컬호스트 (5963)
                      </button>
                      <button
                        className="btn-main btn-secondary-dark"
                        style={{ padding: "6px 12px", fontSize: "0.8rem", color: "#fca5a5" }}
                        onClick={() => {
                          setServerUrl("");
                          localStorage.removeItem("synclink_server_url");
                          setServerTestResult({ status: "idle", message: "" });
                        }}
                        title="서버 주소 설정을 비우고 직접 입력합니다"
                      >
                        초기화 (직접 입력)
                      </button>
                    </div>

                    {/* Server Connection Test Diagnostic Card */}
                    {serverTestResult.status !== "idle" && (
                      <div
                        style={{
                          marginTop: "10px",
                          padding: "10px 14px",
                          borderRadius: "8px",
                          fontSize: "0.82rem",
                          border:
                            serverTestResult.status === "success"
                              ? "1px solid rgba(74, 222, 128, 0.4)"
                              : serverTestResult.status === "error"
                              ? "1px solid rgba(248, 113, 113, 0.4)"
                              : "1px solid rgba(56, 189, 248, 0.4)",
                          background:
                            serverTestResult.status === "success"
                              ? "rgba(34, 197, 94, 0.08)"
                              : serverTestResult.status === "error"
                              ? "rgba(239, 68, 68, 0.08)"
                              : "rgba(56, 189, 248, 0.08)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: "bold" }}>
                          {serverTestResult.status === "testing" && <RefreshCw size={14} className="spin" color="#38bdf8" />}
                          {serverTestResult.status === "success" && <Check size={14} color="#4ade80" />}
                          {serverTestResult.status === "error" && <AlertCircle size={14} color="#f87171" />}
                          <span
                            style={{
                              color:
                                serverTestResult.status === "success"
                                  ? "#4ade80"
                                  : serverTestResult.status === "error"
                                  ? "#f87171"
                                  : "#38bdf8",
                            }}
                          >
                            {serverTestResult.message}
                          </span>
                        </div>
                        {serverTestResult.details && (
                          <div style={{ marginTop: "4px", color: "var(--text-muted)", fontSize: "0.78rem", lineHeight: "1.4" }}>
                            {serverTestResult.details}
                          </div>
                        )}
                        {serverTestResult.status === "error" && (
                          <div style={{ marginTop: "8px" }}>
                            <button
                              type="button"
                              className="btn-main btn-secondary-dark"
                              style={{ padding: "4px 10px", fontSize: "0.74rem" }}
                              onClick={() => invoke("open_permission_settings", { permissionType: "network" })}
                            >
                              macOS 로컬 네트워크 권한 설정 열기 🌐
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="input-field-group" style={{ marginTop: "12px" }}>
                    <label className="input-label">클립보드 동기화</label>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <input
                        type="checkbox"
                        id="autoClip"
                        checked={autoClipboardSync}
                        onChange={(e) => setAutoClipboardSync(e.target.checked)}
                        style={{ accentColor: "var(--primary)" }}
                      />
                      <label htmlFor="autoClip" style={{ fontSize: "0.9rem", color: "var(--text-main)", cursor: "pointer" }}>
                        세션 연결 중 텍스트 복사(`Ctrl+C` / `Ctrl+V`)를 자동으로 양방향 동기화해요
                      </label>
                    </div>
                  </div>

                  <div className="input-field-group" style={{ marginTop: "12px" }}>
                    <label className="input-label">무인 원격 접속 상시 대기</label>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <input
                        type="checkbox"
                        id="autoStandbySetting"
                        checked={autoHostStandby}
                        onChange={(e) => setAutoHostStandby(e.target.checked)}
                        style={{ accentColor: "var(--primary)" }}
                      />
                      <label htmlFor="autoStandbySetting" style={{ fontSize: "0.9rem", color: "var(--text-main)", cursor: "pointer" }}>
                        앱 실행 시 백그라운드에서 자동으로 호스트 대기 상태를 유지해요 (수동 버튼 클릭 없이 외부 접속 허용)
                      </label>
                    </div>
                  </div>

                  <div className="input-field-group" style={{ marginTop: "12px" }}>
                    <label className="input-label">시스템 시작 시 자동 실행 (부팅 시 자동 시작)</label>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <input
                        type="checkbox"
                        id="autoStartSetting"
                        checked={isAutoStartEnabled}
                        onChange={(e) => handleToggleAutoStart(e.target.checked)}
                        style={{ accentColor: "var(--primary)" }}
                      />
                      <label htmlFor="autoStartSetting" style={{ fontSize: "0.9rem", color: "var(--text-main)", cursor: "pointer" }}>
                        컴퓨터를 켤 때 Synclink가 백그라운드에서 자동으로 시작되어 상시 원격 접속이 가능해요
                      </label>
                    </div>
                  </div>

                  <div className="input-field-group" style={{ marginTop: "12px" }}>
                    <label className="input-label">시스템 절전 모드 방지 (Wake Lock)</label>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <input
                        type="checkbox"
                        id="preventSleepSetting"
                        checked={preventSleep}
                        onChange={(e) => setPreventSleep(e.target.checked)}
                        style={{ accentColor: "var(--primary)" }}
                      />
                      <label htmlFor="preventSleepSetting" style={{ fontSize: "0.9rem", color: "var(--text-main)", cursor: "pointer" }}>
                        호스트 대기 또는 원격 제어 중 PC 본체가 절전 모드로 들어가지 않도록 유지해요 (해제 시 OS 전원 설정에 따라 절전 진입)
                      </label>
                    </div>
                  </div>

                  {/* 🤖 멀티 모델 AI 스마트 클립보드 설정 (오픈소스 커뮤니티 에디션 전용) */}
                  <div className="input-field-group" style={{ marginTop: "16px", paddingTop: "14px", borderTop: "1px solid var(--card-border)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                      <label className="input-label" style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--text-main)", fontWeight: 700, margin: 0 }}>
                        <Sparkles size={16} color="var(--primary)" />
                        AI 스마트 클립보드 (Multi-Model Provider)
                      </label>
                      <span
                        style={{
                          fontSize: "0.75rem",
                          padding: "2px 8px",
                          borderRadius: "4px",
                          background: (aiProvider === "ollama" || aiApiKey || geminiApiKey) ? "rgba(34, 197, 94, 0.15)" : "rgba(148, 163, 184, 0.15)",
                          color: (aiProvider === "ollama" || aiApiKey || geminiApiKey) ? "#4ade80" : "var(--text-muted)",
                          border: (aiProvider === "ollama" || aiApiKey || geminiApiKey) ? "1px solid rgba(74, 222, 128, 0.4)" : "1px solid rgba(148, 163, 184, 0.3)",
                        }}
                      >
                        {aiProvider === "ollama" ? "Ollama 로컬 연결" : (aiApiKey || geminiApiKey) ? `${aiProvider.toUpperCase()} 연결됨` : "미등록"}
                      </span>
                    </div>

                    <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", margin: "0 0 12px 0", lineHeight: 1.4 }}>
                      원격 작업 중 복사(Ctrl+C)한 <b>터미널 에러 해결, 번역, 코드 분석</b>에 사용할 AI 모델 공급자를 선택하세요.
                    </p>

                    {/* AI Provider Selector Buttons */}
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "6px", marginBottom: "12px" }}>
                      {[
                        { id: "gemini", label: "Google Gemini", sub: "Gemini 1.5/2.0" },
                        { id: "openai", label: "OpenAI / DeepSeek", sub: "GPT-4o, DeepSeek" },
                        { id: "ollama", label: "Ollama (로컬)", sub: "Llama3, Qwen 무료" },
                        { id: "claude", label: "Anthropic Claude", sub: "Claude 3.5" },
                      ].map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setAiProvider(p.id as any);
                            localStorage.setItem("synclink_ai_provider", p.id);
                          }}
                          style={{
                            padding: "8px 6px",
                            borderRadius: "8px",
                            border: aiProvider === p.id ? "1.5px solid var(--primary)" : "1px solid var(--card-border)",
                            background: aiProvider === p.id ? "rgba(37, 99, 235, 0.15)" : "var(--input-bg)",
                            color: aiProvider === p.id ? "var(--primary)" : "var(--text-main)",
                            cursor: "pointer",
                            textAlign: "center",
                          }}
                        >
                          <div style={{ fontSize: "0.78rem", fontWeight: 700 }}>{p.label}</div>
                          <div style={{ fontSize: "0.68rem", color: "var(--text-muted)", marginTop: "2px" }}>{p.sub}</div>
                        </button>
                      ))}
                    </div>

                    {/* Model Name & Endpoint Inputs */}
                    <div style={{ display: "grid", gridTemplateColumns: aiProvider === "ollama" || aiProvider === "openai" ? "1fr 1fr" : "1fr", gap: "8px", marginBottom: "8px" }}>
                      <div>
                        <label style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginBottom: "3px", display: "block" }}>
                          사용할 모델명 (선택 사항)
                        </label>
                        <input
                          type="text"
                          className="custom-input mono"
                          placeholder={
                            aiProvider === "gemini" ? "gemini-1.5-flash (기본값)" :
                            aiProvider === "openai" ? "gpt-4o-mini 또는 deepseek-chat" :
                            aiProvider === "ollama" ? "llama3.2 또는 qwen2.5" : "claude-3-5-haiku-20241022"
                          }
                          value={aiModel}
                          onChange={(e) => {
                            setAiModel(e.target.value);
                            localStorage.setItem("synclink_ai_model", e.target.value);
                          }}
                          style={{ fontSize: "0.82rem", padding: "6px 10px" }}
                        />
                      </div>

                      {(aiProvider === "ollama" || aiProvider === "openai") && (
                        <div>
                          <label style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginBottom: "3px", display: "block" }}>
                            {aiProvider === "ollama" ? "Ollama 엔드포인트 URL" : "Custom Base URL (DeepSeek 등)"}
                          </label>
                          <input
                            type="text"
                            className="custom-input mono"
                            placeholder={aiProvider === "ollama" ? "http://localhost:11434" : "https://api.openai.com/v1"}
                            value={aiEndpoint}
                            onChange={(e) => {
                              setAiEndpoint(e.target.value);
                              localStorage.setItem("synclink_ai_endpoint", e.target.value);
                            }}
                            style={{ fontSize: "0.82rem", padding: "6px 10px" }}
                          />
                        </div>
                      )}
                    </div>

                    {/* API Key Input */}
                    {aiProvider !== "ollama" ? (
                      <div style={{ display: "flex", gap: "8px" }}>
                        <input
                          type="password"
                          className="custom-input mono"
                          placeholder={`${aiProvider.toUpperCase()} API Key 입력`}
                          value={aiApiKey || (aiProvider === "gemini" ? geminiApiKey : "")}
                          onChange={(e) => {
                            setAiApiKey(e.target.value);
                            if (aiProvider === "gemini") setGeminiApiKey(e.target.value);
                          }}
                          id="multiAiApiKeyInput"
                          style={{ flex: 1, fontSize: "0.85rem" }}
                        />
                        <button
                          type="button"
                          className="btn-main"
                          style={{
                            padding: "8px 16px",
                            fontSize: "0.85rem",
                            background: "var(--input-bg)",
                            border: "1px solid var(--card-border)",
                            color: "var(--text-main)",
                          }}
                          onClick={() => {
                            const val = (aiApiKey || geminiApiKey).trim();
                            localStorage.setItem("synclink_ai_api_key", val);
                            if (aiProvider === "gemini") localStorage.setItem("synclink_gemini_api_key", val);
                            showDialog({
                              type: "success",
                              title: "AI 설정 저장 완료",
                              message: val
                                ? `${aiProvider.toUpperCase()} 설정이 안전하게 저장되었습니다! 이제 AI 클립보드를 자유롭게 사용할 수 있습니다.`
                                : "API 키가 삭제되었습니다.",
                            });
                          }}
                        >
                          저장
                        </button>
                      </div>
                    ) : (
                      <div style={{ background: "rgba(34, 197, 94, 0.08)", border: "1px solid rgba(34, 197, 94, 0.25)", borderRadius: "8px", padding: "8px 12px", fontSize: "0.8rem", color: "#4ade80" }}>
                        ✨ <b>Ollama 로컬 모드</b>: 로컬에 Ollama가 켜져 있으면 별도의 API 키 없이 100% 무료 및 완벽한 오프라인 프라이버시로 동작합니다.
                      </div>
                    )}

                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "8px", flexWrap: "wrap", gap: "8px" }}>
                      {aiProvider === "gemini" ? (
                        <button
                          type="button"
                          className="btn-text"
                          style={{ fontSize: "0.78rem", color: "#38bdf8", textDecoration: "underline", padding: 0, background: "none", border: "none", cursor: "pointer" }}
                          onClick={() => openExternalLink("https://aistudio.google.com/app/apikey")}
                        >
                          👉 Google AI Studio에서 무료 API 키 발급 (완전 무료)
                        </button>
                      ) : aiProvider === "openai" ? (
                        <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                          💡 DeepSeek 사용 시 Base URL에 <code>https://api.deepseek.com/v1</code> 입력
                        </span>
                      ) : aiProvider === "ollama" ? (
                        <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                          💡 <code>ollama run llama3.2</code> 실행 후 즉시 사용 가능
                        </span>
                      ) : (
                        <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                          💡 Anthropic Console 발급 키 입력
                        </span>
                      )}
                      <button
                        type="button"
                        className="btn-main btn-secondary-dark"
                        style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                        onClick={() => openAiAssistant("TypeError: Cannot read properties of undefined (reading 'map')")}
                      >
                        AI 도우미 테스트
                      </button>
                    </div>
                  </div>

                  {/* 테마 설정 (다크 모드 / 라이트 모드) */}
                  <div className="input-field-group" style={{ marginTop: "16px", paddingTop: "14px", borderTop: "1px solid var(--card-border)" }}>
                    <label className="input-label">화면 테마 (Dark / Light Theme)</label>
                    <div style={{ display: "flex", gap: "10px", marginTop: "4px" }}>
                      <button
                        type="button"
                        className="btn-main"
                        style={{
                          flex: 1,
                          padding: "10px 14px",
                          fontSize: "0.85rem",
                          fontWeight: 600,
                          borderRadius: "10px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: "8px",
                          cursor: "pointer",
                          transition: "all 0.2s ease",
                          background: theme === "dark" ? "var(--primary)" : "var(--input-bg)",
                          color: theme === "dark" ? "#ffffff" : "var(--text-muted)",
                          border: theme === "dark" ? "1px solid var(--primary)" : "1px solid var(--card-border)",
                        }}
                        onClick={() => setTheme("dark")}
                      >
                        <Moon size={16} />
                        <span>다크 모드 (Dark HUD)</span>
                      </button>
                      <button
                        type="button"
                        className="btn-main"
                        style={{
                          flex: 1,
                          padding: "10px 14px",
                          fontSize: "0.85rem",
                          fontWeight: 600,
                          borderRadius: "8px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: "8px",
                          cursor: "pointer",
                          transition: "all 0.2s ease",
                          background: theme === "light" ? "var(--primary)" : "var(--input-bg)",
                          color: theme === "light" ? "#ffffff" : "var(--text-muted)",
                          border: theme === "light" ? "1px solid var(--primary)" : "1px solid var(--card-border)",
                        }}
                        onClick={() => setTheme("light")}
                      >
                        <Sun size={16} />
                        <span>라이트 모드 (Light Clean)</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* 무인 원격 접속 및 절전 모드 / 잠금 해제 가이드 */}
                <div className="glass-card" style={{ maxWidth: "600px", marginTop: "16px" }}>
                  <h3 className="card-title" style={{ fontSize: "1rem", marginBottom: "8px", display: "flex", alignItems: "center", gap: "8px" }}>
                    <Zap size={18} color="#f59e0b" />
                    무인 원격 접속 & 절전 모드 / 잠금 해제 가이드
                  </h3>
                  <div style={{ fontSize: "0.85rem", color: "var(--text-muted)", lineHeight: "1.6" }}>
                    <p style={{ margin: "0 0 8px 0" }}>
                      외부에서 언제든 접속하려면 호스트 컴퓨터가 <b>전원 꺼짐(Shutdown)</b> 또는 <b>시스템 절전(Sleep S3)</b>에 들어가지 않아야 합니다.
                    </p>
                    <ul style={{ margin: 0, paddingLeft: "18px" }}>
                      <li style={{ marginBottom: "6px" }}>
                        <b>화면 꺼짐 vs 시스템 절전</b>: 모니터(화면)만 꺼지는 것은 괜찮지만, 컴퓨터 본체가 절전 모드에 들어가면 네트워크가 차단됩니다. Windows 전원 설정에서 <b>[절전 모드: 해당 없음(안 함)]</b>으로 설정하고 <b>[화면 끄기: 15분]</b> 등으로 맞추는 것을 권장합니다.
                      </li>
                      <li style={{ marginBottom: "6px" }}>
                        <b>자동 시스템 절전 방지 탑재</b>: SyncLink 호스트 대기 중에는 OS에 시스템 절전 방지(Power Keep-Alive)를 자동으로 선언하여 본체가 잠들지 않도록 보호합니다.
                      </li>
                      <li style={{ marginBottom: "6px" }}>
                        <b>접속 시 모니터 자동 깨우기</b>: 게스트가 접속하는 순간 잠자던 모니터와 잠금화면을 자동으로 깨웁니다.
                      </li>
                      <li>
                        <b>잠금 화면 원격 로그인</b>: PC가 잠금 화면에 있더라도 원격 화면에서 마우스를 클릭하거나 키보드를 누르면 비밀번호/PIN 입력창이 나타나며, 원격 키보드로 입력하여 정상 로그인할 수 있습니다.
                      </li>
                    </ul>
                  </div>
                </div>

                {/* 앱 버전 및 소프트웨어 업데이트 카드 */}
                <div className="glass-card" style={{ maxWidth: "600px", marginTop: "16px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <h3 className="card-title" style={{ fontSize: "1rem", marginBottom: "4px" }}>
                        <Shield size={18} color="var(--primary)" />
                        버전 및 업데이트
                      </h3>
                      <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>
                        SyncLink <b>v{CURRENT_VERSION}</b> (Community Edition)
                      </div>
                    </div>
                    <button
                      className="btn-main btn-secondary-dark"
                      style={{ padding: "6px 12px", fontSize: "0.8rem", display: "flex", alignItems: "center", gap: "6px" }}
                      onClick={() => handleCheckForUpdate(true)}
                      disabled={isCheckingUpdate}
                    >
                      <RefreshCw size={13} className={isCheckingUpdate ? "spin" : ""} />
                      <span>{isCheckingUpdate ? "확인 중..." : "업데이트 확인"}</span>
                    </button>
                  </div>

                  {/* 신규 버전 발견 시 업데이트 배너 */}
                  {availableUpdate && (
                    <div style={{ marginTop: "12px", background: "rgba(0, 194, 255, 0.1)", border: "1px solid rgba(0, 194, 255, 0.35)", borderRadius: "10px", padding: "12px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <div>
                        <div style={{ fontSize: "0.85rem", fontWeight: 700, color: "#38bdf8" }}>🎉 새로운 버전이 있어요! ({availableUpdate.version})</div>
                        <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>원클릭으로 최신 패치를 다운로드하고 자동 설치해요.</div>
                      </div>
                      <button
                        className="btn-main"
                        style={{ padding: "6px 14px", fontSize: "0.8rem", background: "var(--primary-gradient)", color: "white", border: "none" }}
                        onClick={handleInstallUpdate}
                        disabled={isInstallingUpdate}
                      >
                        {isInstallingUpdate ? "설치 중..." : "지금 업데이트"}
                      </button>
                    </div>
                  )}
                </div>

                {/* Self-Hosted 시그널링 서버 안내 카드 */}
                <div className="glass-card" style={{ maxWidth: "600px", marginTop: "16px" }}>
                  <h3 className="card-title" style={{ fontSize: "1rem", marginBottom: "8px" }}>
                    <Server size={18} color="#34d399" />
                    나만의 시그널링 서버 셀프 호스팅 (Self-Hosted)
                  </h3>
                  <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", lineHeight: 1.5, margin: "0 0 12px 0" }}>
                    개인 VPS 또는 사내 서버에 직접 시그널링 서버를 띄워 독립적인 사설 원격망을 운영할 수 있습니다.
                    리눅스 터미널에서 아래 명령어를 실행하면 <b>자동 설치 및 백그라운드 구동</b>이 완료됩니다.
                  </p>
                  <div style={{ background: "rgba(0,0,0,0.4)", padding: "10px 14px", borderRadius: "8px", fontFamily: "monospace", fontSize: "0.75rem", color: "#38bdf8", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                    <span style={{ wordBreak: "break-all" }}>curl -fsSL https://raw.githubusercontent.com/JungHyunY/synclink/master/signaling-server/install.sh | sudo bash</span>
                    <button
                      className="btn-icon-only"
                      onClick={() => copyToClipboard("curl -fsSL https://raw.githubusercontent.com/JungHyunY/synclink/master/signaling-server/install.sh | sudo bash")}
                      title="리눅스 원클릭 자동 설치 명령어 복사"
                    >
                      {copiedNotification ? <Check size={14} color="#34d399" /> : <Copy size={14} />}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      );

      const renderPrimarySessionView = (paneLabel?: ActivePane) => {
        const isSplitPane = layoutMode === "split";
        return (
          /* ─────────────────── IN-SESSION SCREEN (ACTIVE) ─────────────────── */
          <div
            className={`session-screen ${isSplitPane ? "split-mode" : ""}`}
            ref={videoContainerRef}
            style={isSplitPane ? { display: "flex", flexDirection: "column", height: "100%", width: "100%", overflow: "hidden" } : undefined}
          >
          {/* 2분할 뷰 상단 상태 & 제어 바 */}
          {isSplitPane && (
            <div className="split-pane-header">
              <div className="pane-header-left">
                <span className={`pane-badge ${focusedPane === paneLabel ? "active" : ""}`}>
                  {paneLabel === "left" ? "L 좌측" : "R 우측"}
                </span>
                <span className="pane-device-name" title={sessionRoomId}>
                  {sessionDeviceName || `PC ${formatDeviceId(sessionRoomId)}`}
                </span>
                {ping !== null && (
                  <span
                    className="pane-ping-badge"
                    style={{ color: ping < 50 ? "#34d399" : "#f59e0b" }}
                  >
                    {ping}ms
                  </span>
                )}
                <span className="pane-focus-indicator">
                  {focusedPane === paneLabel ? "🟢 제어 활성" : "클릭하여 제어"}
                </span>
              </div>

              <div className="pane-header-right">
                {/* 🖥️ 화면 맞춤/해상도 스케일 모드 토글 (Fit / Stretch / Cover) */}
                <button
                  type="button"
                  className="pane-header-btn"
                  onClick={() => {
                    setPrimaryFitMode((prev) => {
                      if (prev === "contain") return "fill";
                      if (prev === "fill") return "cover";
                      return "contain";
                    });
                  }}
                  title={`분할 화면 맞춤: ${
                    primaryFitMode === "contain"
                      ? "비율 맞춤 (전체 표시)"
                      : primaryFitMode === "fill"
                      ? "화면 채우기 (여백 없이 꽉 채움)"
                      : "영역 확대 (비율 유지 중앙 확대)"
                  } (클릭하여 전환)`}
                  style={{
                    fontSize: "0.72rem",
                    display: "flex",
                    alignItems: "center",
                    gap: "3px",
                    color: primaryFitMode !== "contain" ? "#38bdf8" : "inherit",
                    borderColor: primaryFitMode !== "contain" ? "rgba(56, 189, 248, 0.4)" : undefined,
                    background: primaryFitMode !== "contain" ? "rgba(56, 189, 248, 0.12)" : undefined,
                  }}
                >
                  <Sliders size={12} />
                  <span>
                    {primaryFitMode === "contain" ? "비율" : primaryFitMode === "fill" ? "채움" : "확대"}
                  </span>
                </button>

                {/* ⚡ 분할 해상도/화질 토글 (720p 30fps 분할최적 vs 1080p 60fps 고화질) */}
                <button
                  type="button"
                  className="pane-header-btn"
                  onClick={() => {
                    const isUltra = sessionQuality === 95;
                    applyQualityPreset(isUltra ? 65 : 95, isUltra ? 30 : 60);
                  }}
                  title={
                    sessionQuality === 95
                      ? "현재: 1080p Ultra 60fps (클릭하여 720p 분할최적화로 전환)"
                      : "현재: 720p 분할최적화 30fps (클릭하여 1080p Ultra로 전환)"
                  }
                  style={{
                    fontSize: "0.72rem",
                    display: "flex",
                    alignItems: "center",
                    gap: "3px",
                    color: sessionQuality === 95 ? "#a855f7" : "#34d399",
                  }}
                >
                  <Zap size={12} />
                  <span>{sessionQuality === 95 ? "1080p" : "720p"}</span>
                </button>

                {/* 한/영 전환 */}
                <button
                  type="button"
                  className="pane-header-btn"
                  onClick={() => {
                    sendRemoteKeyEvent("keydown", "HangulMode", "Lang2");
                    setTimeout(() => {
                      sendRemoteKeyEvent("keyup", "HangulMode", "Lang2");
                    }, 50);
                  }}
                  title="한/영 전환"
                >
                  <span style={{ fontWeight: 700, fontSize: "0.75rem", color: "#38bdf8" }}>한/A</span>
                </button>

                {/* 모니터 전환 */}
                <button
                  type="button"
                  className="pane-header-btn"
                  onClick={() => switchRemoteMonitor(sessionMonitor === 0 ? 1 : 0)}
                  title="모니터 전환"
                >
                  <Monitor size={13} />
                </button>

                {/* 전체화면 */}
                <button
                  type="button"
                  className="pane-header-btn"
                  onClick={toggleFullscreen}
                  title="전체화면"
                >
                  <Maximize2 size={13} />
                </button>

                {/* 세션 종료 */}
                <button
                  type="button"
                  className="pane-header-btn danger"
                  onClick={endSession}
                  title="세션 종료"
                >
                  <Power size={13} />
                </button>
              </div>
            </div>
          )}

          {/* 지능형 재연결 안내 배너 */}
          {reconnectNotice && (
            <div
              style={{
                position: "absolute",
                top: "16px",
                left: "50%",
                transform: "translateX(-50%)",
                zIndex: 9999,
                background: "rgba(220, 38, 38, 0.92)",
                backdropFilter: "blur(8px)",
                color: "#fff",
                padding: "8px 16px",
                borderRadius: "20px",
                fontSize: "0.85rem",
                display: "flex",
                alignItems: "center",
                gap: "10px",
                boxShadow: "0 4px 20px rgba(0,0,0,0.4)",
              }}
            >
              <Activity className="animate-spin" size={16} />
              <span>{reconnectNotice}</span>
              <button
                onClick={() => endSession()}
                style={{
                  background: "rgba(255, 255, 255, 0.25)",
                  border: "none",
                  color: "#fff",
                  borderRadius: "12px",
                  padding: "2px 8px",
                  fontSize: "0.75rem",
                  cursor: "pointer",
                  fontWeight: "bold",
                }}
              >
                취소
              </button>
            </div>
          )}

          {/* 상단 플로팅 글래스모피즘 툴바 (단일 화면 모드일 때만 표시) */}
          {!isSplitPane && (
            isToolbarMinimized ? (
            <div
              className={`in-session-toolbar minimized pos-${toolbarPosition}`}
              onClick={() => setIsToolbarMinimized(false)}
              title="클릭하여 툴바 펼치기"
            >
              <div className="status-dot-sm online" />
              <span className="minimized-title">
                {sessionDeviceName || formatDeviceId(sessionRoomId)}
              </span>
              {ping !== null && (
                <span className="minimized-ping" style={{ color: ping < 50 ? "#34d399" : "#f59e0b" }}>
                  {ping}ms
                </span>
              )}
              {toolbarPosition === "bottom-center" ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </div>
          ) : (
            <div className={`in-session-toolbar pos-${toolbarPosition}`}>
              <div className="toolbar-badge">
                <div className="status-dot-sm online" />
                <span>{sessionDeviceName || formatDeviceId(sessionRoomId)}</span>
                <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginLeft: "4px" }}>({status})</span>
              </div>

              {ping !== null && (
                <div className="toolbar-badge" style={{ color: ping < 50 ? "#34d399" : "#f59e0b" }}>
                  <Activity size={14} />
                  <span>{ping} ms</span>
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginLeft: "4px" }}>• {sessionFps} FPS</span>
                </div>
              )}

              {flowMode === "flow" && (
                <div className="toolbar-badge" style={{ background: "rgba(37, 99, 235, 0.15)", color: "var(--primary)", border: "1px solid rgba(37, 99, 235, 0.4)" }}>
                  <Activity size={14} />
                  <span>SyncLink Flow (KVM)</span>
                </div>
              )}

              {/* 게스트 제어 옵션들 (화면 제어 모드일 때만 표시) */}
              {!isHostMode && flowMode !== "flow" && (
                <>
                  {/* 화질 프리셋 */}
                  <button
                    className={`toolbar-btn ${sessionQuality === 95 ? "active" : ""}`}
                    onClick={() => applyQualityPreset(95, 60)}
                    title="초고화질 (60 FPS)"
                  >
                    <Zap size={14} />
                    <span>Ultra 60fps</span>
                  </button>

                  <button
                    className={`toolbar-btn ${sessionQuality === 65 ? "active" : ""}`}
                    onClick={() => applyQualityPreset(65, 30)}
                    title="균형 화질 (30 FPS)"
                  >
                    <span>Balanced</span>
                  </button>

                  {/* 모니터 전환 */}
                  <button
                    className="toolbar-btn"
                    onClick={() => switchRemoteMonitor(sessionMonitor === 0 ? 1 : 0)}
                    title="화면 전환"
                  >
                    <Monitor size={14} />
                    <span>Display {sessionMonitor + 1}</span>
                  </button>

                  {/* 클립보드 동기화 상태 */}
                  <button
                    className={`toolbar-btn ${autoClipboardSync ? "active" : ""}`}
                    onClick={() => setAutoClipboardSync(!autoClipboardSync)}
                    title="클립보드 자동 동기화 토글"
                  >
                    <Clipboard size={14} />
                    <span>클립보드</span>
                  </button>

                  {/* 프라이버시 블랙스크린 (커튼 모드) */}
                  <button
                    className={`toolbar-btn ${isBlackScreen ? "active" : ""}`}
                    onClick={() => toggleBlackScreen(!isBlackScreen)}
                    title="호스트 현장 모니터 화면 가리기 (프라이버시 모드)"
                  >
                    <EyeOff size={14} color={isBlackScreen ? "#34d399" : "#94a3b8"} />
                    <span>{isBlackScreen ? "화면 가림 On" : "프라이버시"}</span>
                  </button>

                  {/* 원격 마우스 커서 표시 토글 */}
                  <button
                    className={`toolbar-btn ${showVirtualCursor ? "active" : ""}`}
                    onClick={() => setShowVirtualCursor(!showVirtualCursor)}
                    title="원격 마우스 포인터 표시 On/Off"
                  >
                    <MousePointer size={14} color={showVirtualCursor ? "#38bdf8" : "#94a3b8"} />
                    <span>{showVirtualCursor ? "커서 On" : "커서 Off"}</span>
                  </button>

                  {/* 한/영 전환 퀵 버튼 */}
                  <button
                    className="toolbar-btn"
                    onClick={() => {
                      sendRemoteKeyEvent("keydown", "HangulMode", "Lang2");
                      setTimeout(() => {
                        sendRemoteKeyEvent("keyup", "HangulMode", "Lang2");
                      }, 50);
                    }}
                    title="한/영 입력 전환 (Windows: 한영키 / Mac: Ctrl+Space)"
                  >
                    <span style={{ fontWeight: 800, fontSize: "0.8rem", color: "#38bdf8" }}>한/A</span>
                    <span>한/영</span>
                  </button>

                  {/* Mac / Windows 키 매핑 토글 버튼 */}
                  <button
                    className={`toolbar-btn ${isMacSession ? "active" : ""}`}
                    onClick={() => setIsManualMacMode(!isMacSession)}
                    title={
                      isMacSession
                        ? "🍎 Mac 단축키 모드 켜짐 (Windows Ctrl 키를 Mac Cmd ⌘ 키로 자동 매핑). 클릭하여 Win 모드로 전환"
                        : "⊞ Windows 단축키 모드. 클릭하여 Mac 단축키 모드(Ctrl ➔ Cmd ⌘)로 전환"
                    }
                  >
                    <span style={{ fontWeight: 800, fontSize: "0.8rem", color: isMacSession ? "#38bdf8" : "#94a3b8" }}>
                      {isMacSession ? "🍎 Mac" : "⊞ Win"}
                    </span>
                    <span>{isMacSession ? "Cmd 매핑" : "Ctrl 모드"}</span>
                  </button>

                  {/* 원격 단축키 퀵 전송 메뉴 */}
                  <div style={{ position: "relative" }}>
                    <button
                      className={`toolbar-btn ${showShortcutsMenu ? "active" : ""}`}
                      onClick={() => setShowShortcutsMenu(!showShortcutsMenu)}
                      title="단축키 퀵 전송 메뉴"
                    >
                      <Keyboard size={14} />
                      <span>단축키</span>
                    </button>

                    {showShortcutsMenu && (
                      <div
                        className="glass-card"
                        style={{
                          position: "absolute",
                          top: toolbarPosition === "bottom-center" ? "auto" : "100%",
                          bottom: toolbarPosition === "bottom-center" ? "100%" : "auto",
                          left: "50%",
                          transform: "translateX(-50%)",
                          marginTop: toolbarPosition === "bottom-center" ? "0" : "8px",
                          marginBottom: toolbarPosition === "bottom-center" ? "8px" : "0",
                          padding: "6px",
                          width: "210px",
                          display: "flex",
                          flexDirection: "column",
                          gap: "4px",
                          zIndex: 10001,
                          background: "rgba(15, 23, 42, 0.96)",
                          border: "1px solid rgba(255, 255, 255, 0.15)",
                          borderRadius: "10px",
                          boxShadow: "0 10px 25px rgba(0,0,0,0.6)",
                        }}
                      >
                        {/* 복사 (Ctrl+C / Cmd+C) */}
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(isMacSession ? ["command", "c"] : ["control", "c"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">{isMacSession ? "Cmd + C" : "Ctrl + C"}</span>
                          <span className="shortcut-desc">텍스트 복사</span>
                        </button>

                        {/* 붙여넣기 (Ctrl+V / Cmd+V) */}
                        <button
                          className="shortcut-item-btn"
                          onClick={async () => {
                            try {
                              const text = await invoke<string>("get_clipboard_text");
                              if (text) {
                                lastClipboardTextRef.current = text;
                                sendControlEvent({ type: "clipboard-sync", text });
                                socketRef.current?.emit("clipboard-sync", {
                                  targetRoom: sessionRoomId || myDeviceId,
                                  text,
                                });
                              }
                            } catch {}
                            setTimeout(() => {
                              sendRemoteShortcut(isMacSession ? ["command", "v"] : ["control", "v"]);
                            }, 50);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">{isMacSession ? "Cmd + V" : "Ctrl + V"}</span>
                          <span className="shortcut-desc">붙여넣기</span>
                        </button>

                        {/* 전체 선택 (Ctrl+A / Cmd+A) */}
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(isMacSession ? ["command", "a"] : ["control", "a"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">{isMacSession ? "Cmd + A" : "Ctrl + A"}</span>
                          <span className="shortcut-desc">전체 선택</span>
                        </button>

                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteKeyEvent("keydown", "HangulMode", "Lang2");
                            setTimeout(() => {
                              sendRemoteKeyEvent("keyup", "HangulMode", "Lang2");
                            }, 50);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">한/영 전환</span>
                          <span className="shortcut-desc">한글 ↔ 영어</span>
                        </button>
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(["control", "alt", "delete"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">Ctrl + Alt + Del</span>
                          <span className="shortcut-desc">보안 화면</span>
                        </button>
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(["meta"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">Win (시작)</span>
                          <span className="shortcut-desc">시작 메뉴</span>
                        </button>
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(["meta", "d"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">Win + D</span>
                          <span className="shortcut-desc">바탕화면</span>
                        </button>
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(["alt", "tab"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">Alt + Tab</span>
                          <span className="shortcut-desc">작업 전환</span>
                        </button>
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(["control", "shift", "escape"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">Ctrl+Shift+Esc</span>
                          <span className="shortcut-desc">작업 관리자</span>
                        </button>
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(["alt", "f4"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">Alt + F4</span>
                          <span className="shortcut-desc">창 닫기</span>
                        </button>
                        <button
                          className="shortcut-item-btn"
                          onClick={() => {
                            sendRemoteShortcut(["hangulmode"]);
                            setShowShortcutsMenu(false);
                          }}
                        >
                          <span className="shortcut-key">한/영 전환</span>
                          <span className="shortcut-desc">언어 변경</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="toolbar-divider" />

                  {/* 전체화면 */}
                  <button className="toolbar-btn" onClick={toggleFullscreen} title="전체화면">
                    {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                  </button>
                </>
              )}

              <div className="toolbar-divider" />

              {/* AI 스마트 클립보드 도우미 버튼 */}
              <button
                className="toolbar-btn"
                style={{
                  color: "var(--text-main)",
                  borderColor: "var(--card-border)",
                  background: "var(--input-bg)",
                }}
                onClick={() => openAiAssistant()}
                title="AI 스마트 클립보드 도우미 (Ctrl+Space)"
              >
                <Sparkles size={14} color="var(--primary)" />
                <span style={{ fontWeight: 600 }}>AI 클립보드</span>
              </button>

              <div className="toolbar-divider" />

              {/* 툴바 위치 변경 버튼 */}
              <div style={{ position: "relative" }}>
                <button
                  className={`toolbar-btn ${showPosMenu ? "active" : ""}`}
                  onClick={() => setShowPosMenu(!showPosMenu)}
                  title="툴바 위치 변경"
                >
                  <Move size={14} />
                  <span>위치</span>
                </button>

                {showPosMenu && (
                  <div
                    className="glass-card"
                    style={{
                      position: "absolute",
                      top: toolbarPosition === "bottom-center" ? "auto" : "100%",
                      bottom: toolbarPosition === "bottom-center" ? "100%" : "auto",
                      right: 0,
                      marginTop: toolbarPosition === "bottom-center" ? "0" : "8px",
                      marginBottom: toolbarPosition === "bottom-center" ? "8px" : "0",
                      padding: "6px",
                      width: "150px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "4px",
                      zIndex: 10001,
                      background: "rgba(15, 23, 42, 0.96)",
                      border: "1px solid rgba(255, 255, 255, 0.15)",
                      borderRadius: "10px",
                      boxShadow: "0 10px 25px rgba(0,0,0,0.6)",
                    }}
                  >
                    <button
                      className={`shortcut-item-btn ${toolbarPosition === "top-center" ? "active-border" : ""}`}
                      onClick={() => {
                        setToolbarPosition("top-center");
                        setShowPosMenu(false);
                      }}
                    >
                      <span>⬆️ 상단 중앙</span>
                    </button>
                    <button
                      className={`shortcut-item-btn ${toolbarPosition === "top-left" ? "active-border" : ""}`}
                      onClick={() => {
                        setToolbarPosition("top-left");
                        setShowPosMenu(false);
                      }}
                    >
                      <span>↖️ 상단 좌측</span>
                    </button>
                    <button
                      className={`shortcut-item-btn ${toolbarPosition === "top-right" ? "active-border" : ""}`}
                      onClick={() => {
                        setToolbarPosition("top-right");
                        setShowPosMenu(false);
                      }}
                    >
                      <span>↗️ 상단 우측</span>
                    </button>
                    <button
                      className={`shortcut-item-btn ${toolbarPosition === "bottom-center" ? "active-border" : ""}`}
                      onClick={() => {
                        setToolbarPosition("bottom-center");
                        setShowPosMenu(false);
                      }}
                    >
                      <span>⬇️ 하단 중앙</span>
                    </button>
                  </div>
                )}
              </div>

              {/* 새 탭 열기 (다른 PC 동시 제어) */}
              <button
                className="toolbar-btn"
                onClick={handleNewConnectionRequest}
                title="새 세션 탭 열기 (대시보드로 이동하여 추가 PC 동시 연결/분할 제어, 단축키: Ctrl+T)"
              >
                <Plus size={14} />
                <span>새 탭</span>
              </button>

              {/* 툴바 최소화 버튼 */}
              <button
                className="toolbar-btn"
                onClick={() => setIsToolbarMinimized(true)}
                title="툴바 최소화 (접기)"
              >
                {toolbarPosition === "bottom-center" ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
              </button>

              {/* 세션 종료 */}
              <button
                type="button"
                className="btn-main btn-danger-soft"
                style={{ padding: "6px 12px", fontSize: "0.85rem" }}
                onClick={(e) => {
                  e.stopPropagation();
                  endSession();
                }}
                title="원격 세션을 종료합니다"
              >
                <Power size={14} />
                <span>종료</span>
              </button>
            </div>
          )
        )}

          {/* 영상 스트리밍 뷰 혹은 SyncLink Flow 대시보드 */}
          {flowMode === "flow" ? (
            <div className="flow-active-container">
              <div className="flow-status-card">
                <div className="radar-wrapper">
                  <div className="radar-pulse" />
                  <div className="radar-core" style={{ background: "rgba(37, 99, 235, 0.18)", color: "var(--primary)" }}>
                    <Activity size={36} />
                  </div>
                </div>

                <div>
                  <h2 style={{ margin: "0 0 8px 0" }}>SyncLink Flow 활성화됨</h2>
                  <p style={{ color: "var(--text-muted)", margin: 0, fontSize: "0.9rem" }}>
                    {sessionDeviceName || `PC ${formatDeviceId(sessionRoomId)}`}와 가상 KVM이 연결되어 있습니다.
                  </p>
                </div>

                <div
                  className={`flow-indicator-badge ${isControllingFlowRemote ? "controlling-remote" : "local-standby"}`}
                >
                  {isControllingFlowRemote ? (
                    <>
                      <MousePointer size={16} />
                      <span>🎮 {sessionDeviceName || "상대 PC"} 제어 중</span>
                    </>
                  ) : (
                    <>
                      <Monitor size={16} />
                      <span>💻 내 PC 사용 중</span>
                    </>
                  )}
                </div>

                <div className="flow-visual-preview" style={{ width: "100%" }}>
                  {flowDirection === "left" && (
                    <div className="preview-row">
                      <div className={`preview-screen remote ${isControllingFlowRemote ? "active-border" : ""}`}>💻 상대 PC</div>
                      <div className="preview-arrow">⬅️</div>
                      <div className={`preview-screen local ${!isControllingFlowRemote ? "active-border" : ""}`}>💻 내 PC</div>
                    </div>
                  )}
                  {flowDirection === "right" && (
                    <div className="preview-row">
                      <div className={`preview-screen local ${!isControllingFlowRemote ? "active-border" : ""}`}>💻 내 PC</div>
                      <div className="preview-arrow">➡️</div>
                      <div className={`preview-screen remote ${isControllingFlowRemote ? "active-border" : ""}`}>💻 상대 PC</div>
                    </div>
                  )}
                  {flowDirection === "top" && (
                    <div className="preview-col">
                      <div className={`preview-screen remote ${isControllingFlowRemote ? "active-border" : ""}`}>💻 상대 PC</div>
                      <div className="preview-arrow">⬆️</div>
                      <div className={`preview-screen local ${!isControllingFlowRemote ? "active-border" : ""}`}>💻 내 PC</div>
                    </div>
                  )}
                  {flowDirection === "bottom" && (
                    <div className="preview-col">
                      <div className={`preview-screen local ${!isControllingFlowRemote ? "active-border" : ""}`}>💻 내 PC</div>
                      <div className="preview-arrow">⬇️</div>
                      <div className={`preview-screen remote ${isControllingFlowRemote ? "active-border" : ""}`}>💻 상대 PC</div>
                    </div>
                  )}
                </div>

                <div style={{ display: "flex", gap: "10px", width: "100%", marginTop: "10px" }}>
                  <button
                    type="button"
                    className="btn-main btn-secondary-dark"
                    style={{ flex: 1, padding: "10px", fontSize: "0.85rem" }}
                    onClick={() => {
                      invoke("release_kvm_control").catch(() => {});
                      setIsControllingFlowRemote(false);
                    }}
                  >
                    내 PC로 커서 복귀 (Esc)
                  </button>
                  <button
                    type="button"
                    className="btn-main btn-danger-soft"
                    style={{ flex: 1, padding: "10px", fontSize: "0.85rem" }}
                    onClick={(e) => {
                      e.stopPropagation();
                      endSession();
                    }}
                  >
                    Flow 세션 종료
                  </button>
                </div>

                <p className="flow-tip-text">
                  💡 마우스를 화면 <strong>{flowDirection === "right" ? "오른쪽" : flowDirection === "left" ? "왼쪽" : flowDirection === "top" ? "위쪽" : "아래쪽"}</strong> 끝으로 밀면 상대 PC로 마우스와 키보드가 넘어갑니다.
                  <br />
                  언제든 <strong>Esc 키</strong>를 누르면 즉시 내 PC로 제어권이 복귀됩니다.
                </p>
              </div>
            </div>
          ) : (
            /* 영상 스트리밍 뷰 */
            <div className="video-container">
            {isHostMode ? (
              <div className="host-active-box">
                <div className="radar-wrapper">
                  <div className="radar-pulse" />
                  <div className="radar-core">
                    <Cast size={36} />
                  </div>
                </div>
                <div style={{ textAlign: "center" }}>
                  <h2 style={{ margin: "0 0 8px 0" }}>ON AIR</h2>
                  <p style={{ color: "var(--text-muted)", margin: 0 }}>게스트가 현재 PC를 원격 제어하고 있어요.</p>
                </div>
              </div>
            ) : (
              <div
                className="video-wrapper"
                tabIndex={0}
                onContextMenu={(e) => {
                  e.preventDefault();
                  handleRemoteInput(e, "contextmenu");
                }}
                onPointerDown={(e) => {
                  try {
                    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  } catch {}
                  handleRemoteInput(e as any, "mousedown");
                }}
                onPointerUp={(e) => {
                  try {
                    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
                  } catch {}
                  handleRemoteInput(e as any, "mouseup");
                }}
                onPointerMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setGuestCursor({
                    x: e.clientX - rect.left,
                    y: e.clientY - rect.top,
                    visible: true,
                    clicking: e.buttons > 0,
                  });
                  handleRemoteInput(e as any, "mousemove");
                }}
                onWheel={handleWheel}
                style={{ cursor: showVirtualCursor ? "none" : "default" }}
              >
                <video
                  ref={(el) => {
                    (remoteVideoRef as any).current = el;
                    const stream = remoteMediaStream || remoteStreamRef.current;
                    if (el && stream && el.srcObject !== stream) {
                      el.srcObject = stream;
                      el.play().catch(() => {});
                    }
                  }}
                  autoPlay
                  playsInline
                  muted
                  draggable={false}
                  onDragStart={(e) => e.preventDefault()}
                  onLoadedData={(e) => {
                    (e.target as HTMLVideoElement).play().catch(() => {});
                  }}
                  onCanPlay={(e) => {
                    (e.target as HTMLVideoElement).play().catch(() => {});
                  }}
                  style={{ cursor: showVirtualCursor ? "none" : "default", pointerEvents: "none", objectFit: primaryFitMode }}
                />

                {/* 🎯 선명한 원격 마우스 커서 오버레이 (Virtual Remote Cursor) */}
                {showVirtualCursor && guestCursor.visible && (
                  <div
                    style={{
                      position: "absolute",
                      left: `${guestCursor.x}px`,
                      top: `${guestCursor.y}px`,
                      pointerEvents: "none",
                      zIndex: 9999,
                      transformOrigin: "0 0",
                      transform: guestCursor.clicking ? "scale(0.85)" : "scale(1)",
                      transition: "transform 0.05s cubic-bezier(0.2, 0, 0, 1)",
                      filter: "drop-shadow(0 2px 5px rgba(0, 0, 0, 0.75))",
                    }}
                  >
                    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" style={{ display: "block" }}>
                      <path
                        d="M0 0 L0 17 L4.5 13 L7.8 20.2 L10.6 18.9 L7.2 11.8 L12.8 11.8 Z"
                        fill="#ffffff"
                        stroke="#090d16"
                        strokeWidth="1.6"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    </svg>
                    {guestCursor.clicking && (
                      <div
                        style={{
                          position: "absolute",
                          left: "-8px",
                          top: "-8px",
                          width: "16px",
                          height: "16px",
                          borderRadius: "50%",
                          background: "rgba(56, 189, 248, 0.45)",
                          border: "2px solid #38bdf8",
                          pointerEvents: "none",
                        }}
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        </div>
      );
    };

      const renderTabContent = (tabId: string, paneLabel?: ActivePane) => {
        if (tabId === "dashboard" || !tabId) return dashboardView;
        if (tabId.startsWith("new_session_")) {
          return (
            <NewSessionTab
              tabId={tabId}
              onConnect={(targetId, pin, mode, sourceTabId) =>
                handleConnectFromNewSessionTab(targetId, pin, mode, sourceTabId)
              }
              onClose={() => handleCloseSessionTab(tabId)}
              recentDevices={recentDevices}
              savedDevices={savedDevices}
              isConnecting={isConnecting}
              authError={authError}
              isSplitView={layoutMode === "split"}
            />
          );
        }
        if (tabId === "session_primary") return isConnected ? renderPrimarySessionView(paneLabel) : dashboardView;
        const sec = secondarySessions.find((s) => s.id === tabId);
        if (sec) {
          return (
            <RemoteViewport
              session={sec}
              isFocused={focusedPane === paneLabel || layoutMode === "single"}
              onFocus={() => paneLabel && setFocusedPane(paneLabel)}
              onClose={() => handleCloseSessionTab(tabId)}
              onToggleFullscreen={toggleFullscreen}
              isSplitView={layoutMode === "split"}
              paneLabel={paneLabel}
              onSendKeyEvent={(_sess, type, key, code) => sendRemoteKeyEvent(type, key, code)}
            />
          );
        }
        return dashboardView;
      };

      return (
        <>
          <SessionTabBar
            tabs={sessionTabs}
            activeTabId={activeSessionTabId}
            onSelectTab={handleSelectSessionTab}
            onCloseTab={handleCloseSessionTab}
            onNewConnection={handleNewConnectionRequest}
            layoutMode={layoutMode}
            onToggleLayoutMode={handleToggleLayoutMode}
            onOpenAiAssistant={() => openAiAssistant()}
            theme={theme}
            onToggleTheme={() => setTheme(theme === "dark" ? "light" : "dark")}
            isServerConnected={isServerConnected}
          />
          <div className="synclink-main-viewport">
            {layoutMode === "split" ? (
              <div className="dual-split-layout" style={{ position: "relative" }}>
                {/* 2분할 뷰 중앙 미니 플로팅 제어 바 */}
                <div
                  style={{
                    position: "absolute",
                    top: "8px",
                    left: "50%",
                    transform: "translateX(-50%)",
                    zIndex: 1000,
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    background: "rgba(15, 17, 19, 0.88)",
                    backdropFilter: "blur(12px)",
                    border: "1px solid rgba(255, 255, 255, 0.15)",
                    borderRadius: "20px",
                    padding: "3px 8px",
                    boxShadow: "0 4px 15px rgba(0, 0, 0, 0.5)",
                  }}
                >
                  <button
                    type="button"
                    className="pane-header-btn"
                    onClick={handleSwapSplitPanes}
                    title="좌우 화면 위치 맞바꾸기 (단축키: Ctrl+Shift+S)"
                    style={{ fontSize: "0.75rem", display: "flex", alignItems: "center", gap: "4px" }}
                  >
                    <span>⇄ 맞바꾸기</span>
                  </button>
                  <button
                    type="button"
                    className="pane-header-btn"
                    onClick={handleToggleLayoutMode}
                    title="단일 화면으로 전환 (단축키: Ctrl+\)"
                    style={{ fontSize: "0.75rem", display: "flex", alignItems: "center", gap: "4px" }}
                  >
                    <span>▢ 단일 화면</span>
                  </button>
                </div>

                <div
                  className={`split-pane-wrapper left ${focusedPane === "left" ? "active-focus" : ""}`}
                  onClick={() => setFocusedPane("left")}
                >
                  {renderTabContent(splitLeftTabId || "dashboard", "left")}
                </div>
                <div
                  className={`split-pane-wrapper right ${focusedPane === "right" ? "active-focus" : ""}`}
                  onClick={() => setFocusedPane("right")}
                >
                  {renderTabContent(
                    splitRightTabId || (allActiveSessions.length > 1 ? allActiveSessions[1].id : "dashboard"),
                    "right"
                  )}
                </div>
              </div>
            ) : (
              renderTabContent(activeSessionTabId)
            )}
          </div>
        </>
      );
    })()}

      {/* ─────────────────── 기기 추가 모달 ─────────────────── */}
      {showAddModal && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: "rgba(0,0,0,0.75)",
            backdropFilter: "blur(8px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10000,
          }}
        >
          <div className="glass-card" style={{ width: "400px", background: "#111827", borderColor: "rgba(255,255,255,0.15)" }}>
            <h3 style={{ margin: 0, fontSize: "1.2rem" }}>새 원격 기기 등록</h3>

            <div className="input-field-group">
              <label className="input-label">기기 별칭 (이름)</label>
              <input
                className="custom-input"
                placeholder="예: 회사 사무실 PC"
                value={newDeviceName}
                onChange={(e) => setNewDeviceName(e.target.value)}
              />
            </div>

            <div className="input-field-group">
              <label className="input-label">기기 ID (9자리)</label>
              <input
                className="custom-input mono"
                placeholder="000 000 000"
                value={formatDeviceId(newDeviceId)}
                onChange={(e) => setNewDeviceId(e.target.value.replace(/\s+/g, ""))}
              />
            </div>

            <div className="input-field-group">
              <label className="input-label">PIN 비밀번호 (선택사항)</label>
              <input
                className="custom-input mono"
                type="password"
                placeholder="••••••"
                value={newDevicePin}
                onChange={(e) => setNewDevicePin(e.target.value)}
              />
            </div>

            <div className="input-field-group">
              <label className="input-label">메모 (선택사항)</label>
              <input
                className="custom-input"
                placeholder="예: 3층 연구실 4번 좌석"
                value={newDeviceMemo}
                onChange={(e) => setNewDeviceMemo(e.target.value)}
              />
            </div>

            <div style={{ display: "flex", gap: "10px", marginTop: "10px" }}>
              <button
                className="btn-main btn-secondary-dark"
                style={{ flex: 1 }}
                onClick={() => {
                  setShowAddModal(false);
                  setNewDeviceName("");
                  setNewDeviceId("");
                  setNewDevicePin("");
                  setNewDeviceMemo("");
                }}
              >
                취소
              </button>
              <button
                className="btn-main btn-primary-glow"
                style={{ flex: 1 }}
                onClick={() => {
                  if (!newDeviceId || !newDeviceName) {
                    showDialog({
                      type: "warning",
                      title: "입력값 누락",
                      message: "기기 이름과 9자리 ID를 모두 입력해 주세요.",
                    });
                    return;
                  }
                  addSavedDevice(newDeviceId, newDeviceName, newDevicePin, newDeviceMemo);
                  setShowAddModal(false);
                  setNewDeviceName("");
                  setNewDeviceId("");
                  setNewDevicePin("");
                  setNewDeviceMemo("");
                }}
              >
                저장
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─────────────────── ✨ SyncLink AI Smart Clipboard Assistant Modal ─────────────────── */}
      {isAiPanelOpen && (
        <div
          className="ai-modal-overlay"
          onClick={() => setIsAiPanelOpen(false)}
        >
          <div
            className="ai-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="ai-modal-header">
              <div className="ai-modal-brand">
                <div
                  className="ai-icon-badge"
                  style={{
                    padding: 0,
                    overflow: "hidden",
                    border: "1.5px solid rgba(168, 85, 247, 0.6)",
                    boxShadow: "0 0 12px rgba(168, 85, 247, 0.45)",
                    borderRadius: "10px",
                  }}
                >
                  <img
                    src="/synclink_unicorn_thumb.png"
                    alt="AI Synci"
                    style={{ width: "38px", height: "38px", objectFit: "cover", display: "block" }}
                  />
                </div>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 700, color: "var(--text-main)" }}>
                      AI 싱키(Synci) 클립보드 도우미
                    </h3>
                    <span
                      style={{
                        fontSize: "0.72rem",
                        padding: "2px 7px",
                        borderRadius: "5px",
                        background:
                          aiDetectedType === "error"
                            ? "rgba(239, 68, 68, 0.2)"
                            : aiDetectedType === "code"
                            ? "rgba(56, 189, 248, 0.2)"
                            : "rgba(168, 85, 247, 0.2)",
                        color:
                          aiDetectedType === "error"
                            ? "#f87171"
                            : aiDetectedType === "code"
                            ? "#38bdf8"
                            : "#c084fc",
                        border:
                          aiDetectedType === "error"
                            ? "1px solid rgba(239, 68, 68, 0.4)"
                            : aiDetectedType === "code"
                            ? "1px solid rgba(56, 189, 248, 0.4)"
                            : "1px solid rgba(168, 85, 247, 0.4)",
                      }}
                    >
                      {aiDetectedType === "error"
                        ? "🚨 에러 로그 감지"
                        : aiDetectedType === "code"
                        ? "💻 코드 스니펫 감지"
                        : "📄 텍스트"}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: "0.78rem", color: "var(--text-muted)" }}>
                    선택된 모델 ({aiProvider === "gemini" ? "Google Gemini" : aiProvider === "openai" ? "OpenAI / DeepSeek" : aiProvider === "ollama" ? "Ollama 로컬 AI" : "Anthropic Claude"})로 클립보드 텍스트를 즉시 분석합니다
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn-icon-only"
                onClick={() => setIsAiPanelOpen(false)}
                title="닫기 (Esc)"
              >
                <X size={18} />
              </button>
            </div>

            {/* Clipboard Target Text Preview / Input */}
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                <label style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--text-muted)" }}>
                  분석 대상 텍스트 (클립보드)
                </label>
                <button
                  type="button"
                  className="btn-text"
                  style={{ fontSize: "0.75rem", color: "#38bdf8", padding: 0, background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px" }}
                  onClick={async () => {
                    try {
                      const txt = await invoke<string>("get_clipboard_text");
                      if (txt) {
                        setAiInputText(txt);
                        setAiDetectedType(detectContentType(txt));
                      }
                    } catch {}
                  }}
                >
                  <RefreshCw size={11} />
                  <span>클립보드 다시 읽기</span>
                </button>
              </div>
              <textarea
                className="ai-input-preview"
                style={{ width: "100%", height: "80px", resize: "vertical", boxSizing: "border-box" }}
                value={aiInputText}
                onChange={(e) => {
                  setAiInputText(e.target.value);
                  setAiDetectedType(detectContentType(e.target.value));
                }}
                placeholder="분석할 에러 로그, 코드, 외국어 텍스트를 입력하거나 복사(Ctrl+C)하세요."
              />
            </div>

            {/* Quick Action Selector Tabs */}
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <div className="ai-pill-tabs">
                <button
                  type="button"
                  className={`ai-pill-btn ${aiAction === "error" ? "active" : ""}`}
                  onClick={() => {
                    setAiAction("error");
                    handleRunAi("error");
                  }}
                >
                  <AlertCircle size={14} color="#f87171" />
                  <span>🚨 에러 해결책 분석</span>
                </button>
                <button
                  type="button"
                  className={`ai-pill-btn ${aiAction === "translate" ? "active" : ""}`}
                  onClick={() => {
                    setAiAction("translate");
                    handleRunAi("translate");
                  }}
                >
                  <Globe size={14} color="#38bdf8" />
                  <span>🌐 한국어 번역 & 요약</span>
                </button>
                <button
                  type="button"
                  className={`ai-pill-btn ${aiAction === "code" ? "active" : ""}`}
                  onClick={() => {
                    setAiAction("code");
                    handleRunAi("code");
                  }}
                >
                  <Code size={14} color="#34d399" />
                  <span>💻 코드 설명 & 개선</span>
                </button>
                <button
                  type="button"
                  className={`ai-pill-btn ${aiAction === "custom" ? "active" : ""}`}
                  onClick={() => setAiAction("custom")}
                >
                  <Sparkles size={14} color="#d8b4fe" />
                  <span>✍️ 맞춤 질문</span>
                </button>
              </div>

              {aiAction === "custom" && (
                <div style={{ display: "flex", gap: "8px" }}>
                  <input
                    type="text"
                    className="custom-input"
                    placeholder="예: 이 코드의 시간 복잡도를 알려줘, 또는 정규식으로 바꿔줘"
                    value={aiCustomPrompt}
                    onChange={(e) => setAiCustomPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRunAi("custom");
                    }}
                    style={{ flex: 1, fontSize: "0.85rem" }}
                    autoFocus
                  />
                  <button
                    type="button"
                    className="btn-main btn-primary"
                    style={{ padding: "6px 14px", fontSize: "0.82rem" }}
                    onClick={() => handleRunAi("custom")}
                    disabled={aiLoading}
                  >
                    질문하기
                  </button>
                </div>
              )}
            </div>

            {/* AI Result View Panel */}
            {(aiOutputText || aiLoading || aiError) && (
              <div className="ai-result-panel">
                {aiLoading && (
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", color: "#c084fc", padding: "16px 0" }}>
                    <RefreshCw size={18} className="spin" />
                    <span style={{ fontSize: "0.9rem", fontWeight: 600 }}>Gemini AI가 초고속 분석 중입니다...</span>
                  </div>
                )}

                {aiError && (
                  <div style={{ color: "#fca5a5", fontSize: "0.85rem" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 700, marginBottom: "4px" }}>
                      <AlertCircle size={15} color="#ef4444" />
                      <span>분석 실패</span>
                    </div>
                    <div>{aiError}</div>
                    {!geminiApiKey && (
                      <button
                        type="button"
                        className="btn-main"
                        style={{ marginTop: "10px", padding: "6px 12px", fontSize: "0.8rem", background: "rgba(168, 85, 247, 0.2)", borderColor: "rgba(168, 85, 247, 0.5)" }}
                        onClick={() => {
                          setIsAiPanelOpen(false);
                          setActiveTab("settings");
                        }}
                      >
                        [설정] 탭에서 무료 API 키 등록하기 👉
                      </button>
                    )}
                  </div>
                )}

                {aiOutputText && !aiLoading && (
                  <div>{aiOutputText}</div>
                )}
              </div>
            )}

            {/* Footer Buttons */}
            <div className="ai-action-footer">
              <span style={{ fontSize: "0.75rem", color: "var(--text-dim)" }}>
                단축키: <b>Ctrl+Space</b> 또는 <b>Cmd+K</b>
              </span>
              <div style={{ display: "flex", gap: "8px" }}>
                {aiOutputText && (
                  <button
                    type="button"
                    className="btn-main"
                    style={{
                      padding: "8px 16px",
                      fontSize: "0.85rem",
                      background: "linear-gradient(135deg, rgba(34, 197, 94, 0.25) 0%, rgba(16, 185, 129, 0.25) 100%)",
                      borderColor: "rgba(74, 222, 128, 0.5)",
                      color: "#4ade80",
                      fontWeight: 700,
                    }}
                    onClick={handleCopyAiResult}
                  >
                    <Copy size={14} />
                    <span>결과 클립보드 복사</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn-main btn-secondary-dark"
                  style={{ padding: "8px 14px", fontSize: "0.85rem" }}
                  onClick={() => setIsAiPanelOpen(false)}
                >
                  닫기
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─────────────────── 초기 시그널링 서버 설정 화면 (서버 주소 미설정 시) ─────────────────── */}
      {(!serverUrl || serverUrl.trim() === "") && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: "rgba(6, 11, 24, 0.92)",
            backdropFilter: "blur(24px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
          }}
        >
          <div
            className="glass-card"
            style={{
              width: "480px",
              maxWidth: "92vw",
              padding: "36px 32px",
              background: "#0B132B",
              border: "1px solid rgba(0, 194, 255, 0.35)",
              boxShadow: "0 24px 60px rgba(0, 0, 0, 0.9), 0 0 35px rgba(0, 102, 255, 0.2)",
              borderRadius: "20px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "14px", marginBottom: "16px" }}>
              <div
                style={{
                  width: "46px",
                  height: "46px",
                  borderRadius: "14px",
                  background: "var(--primary-gradient)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "white",
                  boxShadow: "0 0 20px rgba(37, 99, 235, 0.4)",
                  flexShrink: 0,
                }}
              >
                <Server size={24} />
              </div>
              <div>
                <h2 style={{ margin: 0, fontSize: "1.25rem", fontWeight: 800, color: "var(--text-main)" }}>SyncLink 서버 설정</h2>
                <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--text-muted)" }}>보안 사설 통신망을 위한 시그널링 서버 주소를 지정해 주세요</p>
              </div>
            </div>

            <p style={{ fontSize: "0.85rem", color: "#94a3b8", lineHeight: 1.5, margin: "0 0 18px 0" }}>
              SyncLink는 독립적이고 프라이버시를 존중하는 <b>오픈소스 P2P 원격 제어 솔루션</b>입니다. 중앙 게이트웨이를 강제하지 않으므로, 신호를 중계할 자체 시그널링 서버 또는 로컬 서버 주소를 지정해 주십시오.
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const input = form.elements.namedItem("initialServerInput") as HTMLInputElement;
                if (input && input.value.trim()) {
                  const formatted = normalizeServerUrl(input.value.trim());
                  setServerUrl(formatted);
                  localStorage.setItem("synclink_server_url", formatted);
                }
              }}
            >
              <div className="input-field-group" style={{ marginBottom: "14px" }}>
                <label className="input-label" style={{ fontWeight: 600 }}>시그널링 서버 주소 (URL / IP)</label>
                <input
                  id="initialServerInput"
                  name="initialServerInput"
                  className="input-text mono"
                  placeholder="예: http://192.168.0.10:5963 또는 http://내서버:5963"
                  defaultValue=""
                  autoFocus
                  required
                  style={{ fontSize: "0.9rem", padding: "12px 14px", borderColor: "rgba(0, 194, 255, 0.4)" }}
                />
              </div>

              <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn-main btn-secondary-dark"
                  style={{ flex: 1, padding: "8px 10px", fontSize: "0.8rem", color: "#38bdf8", borderColor: "rgba(56, 189, 248, 0.4)" }}
                  onClick={() => {
                    const input = document.getElementById("initialServerInput") as HTMLInputElement;
                    if (input) handleTestServerConnection(input.value);
                  }}
                  disabled={serverTestResult.status === "testing"}
                >
                  {serverTestResult.status === "testing" ? (
                    <>
                      <RefreshCw size={13} className="spin" style={{ marginRight: "4px" }} />
                      연결 확인 중...
                    </>
                  ) : (
                    <>
                      <Zap size={13} style={{ marginRight: "4px" }} />
                      서버 연결 테스트
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="btn-main btn-secondary-dark"
                  style={{ flex: 1, padding: "8px 10px", fontSize: "0.8rem" }}
                  onClick={() => {
                    const input = document.getElementById("initialServerInput") as HTMLInputElement;
                    if (input) input.value = "http://localhost:5963";
                    setServerUrl("http://localhost:5963");
                    localStorage.setItem("synclink_server_url", "http://localhost:5963");
                  }}
                >
                  로컬호스트 (5963)
                </button>
              </div>

              {/* 연결 테스트 결과 알림 */}
              {serverTestResult.status !== "idle" && (
                <div
                  style={{
                    marginBottom: "14px",
                    padding: "10px 14px",
                    borderRadius: "8px",
                    fontSize: "0.82rem",
                    border:
                      serverTestResult.status === "success"
                        ? "1px solid rgba(74, 222, 128, 0.4)"
                        : serverTestResult.status === "error"
                        ? "1px solid rgba(248, 113, 113, 0.4)"
                        : "1px solid rgba(56, 189, 248, 0.4)",
                    background:
                      serverTestResult.status === "success"
                        ? "rgba(34, 197, 94, 0.08)"
                        : serverTestResult.status === "error"
                        ? "rgba(239, 68, 68, 0.08)"
                        : "rgba(56, 189, 248, 0.08)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: "bold" }}>
                    {serverTestResult.status === "testing" && <RefreshCw size={14} className="spin" color="#38bdf8" />}
                    {serverTestResult.status === "success" && <Check size={14} color="#4ade80" />}
                    {serverTestResult.status === "error" && <AlertCircle size={14} color="#f87171" />}
                    <span
                      style={{
                        color:
                          serverTestResult.status === "success"
                            ? "#4ade80"
                            : serverTestResult.status === "error"
                            ? "#f87171"
                            : "#38bdf8",
                      }}
                    >
                      {serverTestResult.message}
                    </span>
                  </div>
                  {serverTestResult.details && (
                    <div style={{ marginTop: "4px", color: "var(--text-muted)", fontSize: "0.78rem", lineHeight: "1.4" }}>
                      {serverTestResult.details}
                    </div>
                  )}
                  {serverTestResult.status === "error" && (
                    <div style={{ marginTop: "8px" }}>
                      <button
                        type="button"
                        className="btn-main btn-secondary-dark"
                        style={{ padding: "4px 10px", fontSize: "0.74rem" }}
                        onClick={() => invoke("open_permission_settings", { permissionType: "network" })}
                      >
                        macOS 로컬 네트워크 권한 설정 열기 🌐
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div style={{ background: "rgba(0, 0, 0, 0.35)", borderRadius: "10px", padding: "12px", marginBottom: "22px", border: "1px solid rgba(255, 255, 255, 0.08)" }}>
                <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--primary)", marginBottom: "4px" }}>💡 아직 시그널링 서버가 없으신가요?</div>
                <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", lineHeight: 1.4 }}>
                  윈도우는 <span style={{ color: "#38bdf8", fontWeight: 600 }}>signaling-server/start-windows.bat</span> 더블 클릭, 또는 터미널에서:
                </div>
                <div style={{ marginTop: "6px", fontFamily: "monospace", fontSize: "0.75rem", color: "#34d399", background: "rgba(0,0,0,0.5)", padding: "6px 8px", borderRadius: "6px" }}>
                  cd signaling-server && npm install && npm start
                </div>
              </div>

              <button
                type="submit"
                className="btn-main btn-primary"
                style={{ width: "100%", padding: "12px", fontSize: "0.95rem", fontWeight: 700, borderRadius: "10px" }}
              >
                <span>서버 저장 및 시작하기</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 🌟 Custom In-App Modal Dialog (Replaces native browser alert/confirm popups) */}
      {dialogConfig && dialogConfig.isOpen && (
        <div
          className="custom-dialog-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              if (dialogConfig.onCancel) dialogConfig.onCancel();
              closeDialog();
            }
          }}
        >
          <div className="custom-dialog-card">
            <div style={{ display: "flex", alignItems: "flex-start", gap: "14px" }}>
              <div className={`custom-dialog-icon-wrapper ${dialogConfig.type || "info"}`}>
                {dialogConfig.type === "success" && <CheckCircle2 size={24} />}
                {dialogConfig.type === "warning" && <AlertCircle size={24} />}
                {dialogConfig.type === "error" && <XCircle size={24} />}
                {dialogConfig.type === "update" && <Sparkles size={24} />}
                {(!dialogConfig.type || dialogConfig.type === "info") && <Info size={24} />}
              </div>
              <div style={{ flex: 1 }}>
                <h3 className="custom-dialog-title">{dialogConfig.title}</h3>
              </div>
            </div>

            <div className="custom-dialog-message">{dialogConfig.message}</div>

            <div className="custom-dialog-footer" style={{ display: "flex", justifyContent: "flex-end", gap: "8px", alignItems: "center" }}>
              {dialogConfig.cancelText && (
                <button
                  type="button"
                  className="btn-main btn-secondary-dark"
                  style={{ padding: "8px 16px", fontSize: "0.88rem" }}
                  onClick={() => {
                    if (dialogConfig.onCancel) dialogConfig.onCancel();
                    closeDialog();
                  }}
                >
                  {dialogConfig.cancelText}
                </button>
              )}
              {dialogConfig.neutralText && (
                <button
                  type="button"
                  className="btn-main"
                  style={{
                    padding: "8px 16px",
                    fontSize: "0.88rem",
                    background: "rgba(239, 68, 68, 0.15)",
                    color: "#f87171",
                    border: "1px solid rgba(239, 68, 68, 0.35)",
                    borderRadius: "8px",
                  }}
                  onClick={() => {
                    if (dialogConfig.onNeutral) dialogConfig.onNeutral();
                    closeDialog();
                  }}
                >
                  {dialogConfig.neutralText}
                </button>
              )}
              <button
                type="button"
                className="btn-main btn-primary"
                style={{ padding: "8px 22px", fontSize: "0.88rem" }}
                onClick={() => {
                  if (dialogConfig.onConfirm) dialogConfig.onConfirm();
                  closeDialog();
                }}
                autoFocus
              >
                {dialogConfig.confirmText || "확인"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SyncLink 초기 시작 사용 가이드 / 튜토리얼 모달 */}
      <GuideModal
        isOpen={isGuideModalOpen}
        onClose={() => setIsGuideModalOpen(false)}
        onOpenExternalLink={openExternalLink}
        onNavigateTab={(tab) => {
          setActiveTab(tab);
          setIsGuideModalOpen(false);
        }}
      />
    </div>
  );
}

export default App;