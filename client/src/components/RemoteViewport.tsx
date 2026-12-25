import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  Zap,
  Scan,
  Gauge,
  Monitor,
  Keyboard,
  Maximize2,
  Power,
  ChevronDown,
  ChevronUp,
  Sliders,
  EyeOff,
} from "lucide-react";
import { RemoteSession } from "../types/session";
import { ViewOnlyNotice } from "./ViewOnlyNotice";
import { RELAY_QUALITY_NOTE } from "../services/linkPath";
import { SCREEN_COVER_TITLE } from "../services/screenCover";
import { useRemoteView } from "../services/remoteView";
import { FIT_MODES, FitMode } from "../services/viewFit";

interface RemoteViewportProps {
  session: RemoteSession;
  isFocused?: boolean;
  onFocus?: () => void;
  onClose?: () => void;
  onToggleFullscreen?: () => void;
  onToggleScreenCover?: () => void;
  isSplitView?: boolean;
  paneLabel?: "left" | "right";
  onSendKeyEvent?: (session: RemoteSession, type: "keydown" | "keyup", key: string, code?: string) => void;
}

export const RemoteViewport: React.FC<RemoteViewportProps> = ({
  session,
  isFocused = true,
  onFocus,
  onClose,
  onToggleFullscreen,
  onToggleScreenCover,
  isSplitView = false,
  paneLabel,
  onSendKeyEvent,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [guestCursor, setGuestCursor] = useState<{
    x: number;
    y: number;
    visible: boolean;
    clicking: boolean;
  }>({
    x: 0,
    y: 0,
    visible: false,
    clicking: false,
  });

  const [showVirtualCursor] = useState(true);
  const [sessionQuality, setSessionQuality] = useState(session.quality || 65);
  const [sessionMonitor, setSessionMonitor] = useState(session.monitor || 0);
  const [showShortcutsMenu, setShowShortcutsMenu] = useState(false);
  const [isToolbarMinimized, setIsToolbarMinimized] = useState(isSplitView);
  const [fitMode, setFitMode] = useState<FitMode>("contain");

  // 2중 분할 화면 상태에 따라 호스트 스트림 해상도 및 화질 자동 적응
  useEffect(() => {
    if (isSplitView || session.relayed) {
      // 2분할 시 화면 폭이 절반으로 축소되므로 대역폭 절약과 듀얼 스트림 지연 방지를 위해 720p/30fps(quality 65)로 자동 스케일 다운
      setSessionQuality(65);
      sendControlEvent({ type: "change-quality", quality: 65, fps: 30 });
    } else {
      // 단일 화면 복귀 시 원래의 고화질(1080p/60fps)로 자동 복원
      setSessionQuality(95);
      sendControlEvent({ type: "change-quality", quality: 95, fps: 60 });
    }
  }, [isSplitView, session.relayed]);

  // 미디어 스트림 자동 연결
  useEffect(() => {
    const video = videoRef.current;
    if (video && session.remoteStream) {
      if (video.srcObject !== session.remoteStream) {
        video.srcObject = session.remoteStream;
      }
      video.muted = true;
      video.play().catch((err) => {
        console.warn(`[Viewport ${session.id}] Play warning:`, err);
      });
      video.onloadedmetadata = () => {
        video.play().catch(() => {});
      };
    }
  }, [session.remoteStream, session.id]);

  // 제어 이벤트 전송 유틸리티
  const sendControlEvent = (payload: any) => {
    if (session.controlChannel && session.controlChannel.readyState === "open") {
      try {
        session.controlChannel.send(JSON.stringify(payload));
        return;
      } catch (e) {
        console.warn("[Viewport] DataChannel send failed:", e);
      }
    }
    if (session.socket && session.socket.connected) {
      session.socket.emit("control-event", {
        ...payload,
        targetRoom: session.roomId,
      });
    }
  };

  const changeQuality = (quality: 65 | 95) => {
    setSessionQuality(quality);
    sendControlEvent({ type: "change-quality", quality, fps: quality === 95 ? 60 : 30 });
  };

  /** 실제 크기는 원본 해상도로 받아야 뜻이 있으므로 고화질로 바꾼다. */
  const chooseFit = (mode: FitMode) => {
    setFitMode(mode);
    if (mode === "actual" && sessionQuality !== 95) changeQuality(95);
  };
  useEffect(() => {
    if (sessionQuality !== 95) setFitMode((mode) => (mode === "actual" ? "contain" : mode));
  }, [sessionQuality]);

  const remoteView = useRemoteView({
    video: videoRef,
    mode: fitMode,
    relayed: session.relayed,
    send: sendControlEvent,
    onPan: (at) => sendControlEvent({ type: "mousemove", ...at, monitorIndex: sessionMonitor }),
  });

  // 마우스 입력 핸들러
  const handleRemoteInput = (e: React.MouseEvent, type: string) => {
    if (onFocus) onFocus();

    const video = (e.currentTarget.tagName === "VIDEO" ? e.currentTarget : videoRef.current) as HTMLVideoElement;
    if (!video) return;

    if (type === "mousedown" || type === "click") {
      containerRef.current?.focus();
    }

    const at = remoteView.locate(e);
    if (!at) return;
    const { x, y } = at;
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
    }
  };

  // 마우스 휠
  const handleWheel = (e: React.WheelEvent) => {
    if (onFocus) onFocus();
    e.preventDefault();
    sendControlEvent({
      type: "wheel",
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      monitorIndex: sessionMonitor,
    });
  };

  // 한/영 전환 키 전송
  const triggerHangulToggle = () => {
    if (onSendKeyEvent) {
      onSendKeyEvent(session, "keydown", "HangulMode", "Lang2");
      setTimeout(() => {
        onSendKeyEvent(session, "keyup", "HangulMode", "Lang2");
      }, 50);
    } else {
      sendControlEvent({ type: "keydown", key: "HangulMode", code: "Lang2" });
      setTimeout(() => {
        sendControlEvent({ type: "keyup", key: "HangulMode", code: "Lang2" });
      }, 50);
    }
  };

  // 원격 단축키
  const sendShortcut = (keys: string[]) => {
    sendControlEvent({ type: "shortcut", keys });
    setShowShortcutsMenu(false);
  };

  return (
    <div
      ref={containerRef}
      className={`remote-viewport-container ${isFocused ? "focused" : "unfocused"} ${
        isSplitView ? "split-mode" : ""
      }`}
      onClick={() => onFocus && onFocus()}
      tabIndex={0}
    >
      {session.viewOnly && <ViewOnlyNotice onTake={() => sendControlEvent({ type: "take-control" })} />}

      {/* 2분할 뷰 상단 상태 & 제어 바 */}
      {isSplitView && (
        <div className="split-pane-header">
          <div className="pane-header-left">
            <span className={`pane-badge ${isFocused ? "active" : ""}`}>
              {paneLabel === "left" ? "L 좌측" : "R 우측"}
            </span>
            <span className="pane-device-name" title={session.roomId}>
              {session.deviceName || `PC ${session.roomId}`}
            </span>
            {session.ping !== null && (
              <span
                className="pane-ping-badge"
                style={{ color: session.ping < 50 ? "#34d399" : "#f59e0b" }}
              >
                {session.ping}ms
              </span>
            )}
            <span className="pane-focus-indicator">
              {isFocused ? "🟢 제어 활성" : "클릭하여 제어"}
            </span>
          </div>

          <div className="pane-header-right">
            {/* 🖥️ 화면 맞춤/해상도 스케일 모드 토글 (Fit / Stretch / Cover) */}
            <button
              type="button"
              className="pane-header-btn"
              onClick={() => {
                const { next } = FIT_MODES[fitMode];
                chooseFit(next === "actual" && session.relayed ? "contain" : next);
              }}
              title={`분할 화면 맞춤: ${FIT_MODES[fitMode].title} (클릭하여 전환)`}
              style={{
                fontSize: "0.72rem",
                display: "flex",
                alignItems: "center",
                gap: "3px",
                color: fitMode !== "contain" ? "#38bdf8" : "inherit",
                borderColor: fitMode !== "contain" ? "rgba(56, 189, 248, 0.4)" : undefined,
                background: fitMode !== "contain" ? "rgba(56, 189, 248, 0.12)" : undefined,
              }}
            >
              <Sliders size={12} />
              <span>
                {FIT_MODES[fitMode].label}
              </span>
            </button>

            {/* ⚡ 분할 해상도/화질 토글 (720p 30fps 분할최적 vs 1080p 60fps 고화질) */}
            <button
              type="button"
              className="pane-header-btn"
              disabled={session.relayed}
              onClick={() => changeQuality(sessionQuality === 95 ? 65 : 95)}
              title={
                session.relayed
                  ? RELAY_QUALITY_NOTE
                  : sessionQuality === 95
                  ? "현재: 고화질, 창 크기에 맞춤 (클릭하여 속도 우선으로 전환)"
                  : "현재: 속도 우선 30fps (클릭하여 고화질로 전환)"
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
              <span>{sessionQuality === 95 ? "고화질" : "속도"}</span>
            </button>

            <button
              type="button"
              className="pane-header-btn"
              onClick={triggerHangulToggle}
              title="한/영 전환"
            >
              <span style={{ fontWeight: 700, fontSize: "0.75rem", color: "#38bdf8" }}>한/A</span>
            </button>

            <button
              type="button"
              className="pane-header-btn"
              onClick={() => {
                const nextMon = sessionMonitor === 0 ? 1 : 0;
                setSessionMonitor(nextMon);
                sendControlEvent({ type: "switch-monitor", monitorIndex: nextMon });
              }}
              title="모니터 전환"
            >
              <Monitor size={13} />
            </button>

            <button
              type="button"
              className={`pane-header-btn ${session.isBlackScreen ? "active" : ""}`}
              aria-pressed={session.isBlackScreen}
              disabled={session.viewOnly}
              onClick={onToggleScreenCover}
              title={SCREEN_COVER_TITLE}
            >
              <EyeOff size={13} />
            </button>

            {onToggleFullscreen && (
              <button
                type="button"
                className="pane-header-btn"
                onClick={onToggleFullscreen}
                title="전체화면"
              >
                <Maximize2 size={13} />
              </button>
            )}

            {onClose && (
              <button
                type="button"
                className="pane-header-btn danger"
                onClick={onClose}
                title="이 세션 종료"
              >
                <Power size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* 플로팅 툴바 (단일 화면 모드 또는 펼침 시) */}
      {!isSplitView && (
        <div className={`in-session-toolbar ${isToolbarMinimized ? "minimized" : ""} pos-top-center`}>
          {isToolbarMinimized ? (
            <div
              className="minimized-wrapper"
              onClick={() => setIsToolbarMinimized(false)}
              title="툴바 펼치기"
            >
              <div className="status-dot-sm online" />
              <span className="minimized-title">
                {session.deviceName || `PC ${session.roomId}`}
              </span>
              {session.ping !== null && (
                <span
                  className="minimized-ping"
                  style={{ color: session.ping < 50 ? "#34d399" : "#f59e0b" }}
                >
                  {session.ping}ms
                </span>
              )}
              <ChevronDown size={14} />
            </div>
          ) : (
            <div className="expanded-wrapper">
              <div className="toolbar-badge">
                <div className="status-dot-sm online" />
                <span>{session.deviceName || `PC ${session.roomId}`}</span>
              </div>

              {session.ping !== null && (
                <div
                  className="toolbar-badge"
                  style={{ color: session.ping < 50 ? "#34d399" : "#f59e0b" }}
                >
                  <Activity size={14} />
                  <span>{session.ping} ms{session.relayed && " · 중계"}</span>
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginLeft: "4px" }}>
                    • {session.fps || 30} FPS
                  </span>
                </div>
              )}

              {/* 화질 프리셋 */}
              <button
                className={`toolbar-btn ${sessionQuality === 95 ? "active" : ""}`}
                disabled={session.relayed}
                onClick={() => changeQuality(95)}
                title={session.relayed ? RELAY_QUALITY_NOTE : "고화질 (창 크기에 맞춘 해상도)"}
              >
                <Zap size={14} />
                <span className="toolbar-label">고화질</span>
              </button>

              <button
                className={`toolbar-btn ${sessionQuality === 65 ? "active" : ""}`}
                onClick={() => changeQuality(65)}
                title="속도 우선 (화질을 낮춰 더 부드럽게)"
              >
                <Gauge size={14} />
                <span className="toolbar-label">속도 우선</span>
              </button>

              <button
                className={`toolbar-btn ${fitMode === "actual" && !session.relayed ? "active" : ""}`}
                disabled={session.relayed}
                onClick={() => chooseFit(fitMode === "actual" ? "contain" : "actual")}
                title={session.relayed ? RELAY_QUALITY_NOTE : FIT_MODES.actual.title}
              >
                <Scan size={14} />
                <span className="toolbar-label">실제 크기</span>
              </button>

              {/* 모니터 전환 */}
              <button
                className="toolbar-btn"
                onClick={() => {
                  const nextMon = sessionMonitor === 0 ? 1 : 0;
                  setSessionMonitor(nextMon);
                  sendControlEvent({ type: "switch-monitor", monitorIndex: nextMon });
                }}
                title="화면 전환"
              >
                <Monitor size={14} />
                <span>{sessionMonitor + 1}</span>
              </button>

              {/* 화면 가림 */}
              <button
                className={`toolbar-btn ${session.isBlackScreen ? "active" : ""}`}
                aria-pressed={session.isBlackScreen}
                disabled={session.viewOnly}
                onClick={onToggleScreenCover}
                title={SCREEN_COVER_TITLE}
              >
                <EyeOff size={14} />
                <span className="toolbar-label">화면 가림</span>
              </button>

              {/* 한/영 전환 */}
              <button className="toolbar-btn" onClick={triggerHangulToggle} title="한/영 입력 전환">
                <span style={{ fontWeight: 800, fontSize: "0.8rem", color: "#38bdf8" }}>한/A</span>
                <span className="toolbar-label">한/영</span>
              </button>

              {/* 단축키 메뉴 */}
              <div style={{ position: "relative" }}>
                <button
                  className={`toolbar-btn ${showShortcutsMenu ? "active" : ""}`}
                  onClick={() => setShowShortcutsMenu(!showShortcutsMenu)}
                  title="단축키 퀵 전송"
                >
                  <Keyboard size={14} />
                  <span className="toolbar-label">단축키</span>
                </button>

                {showShortcutsMenu && (
                  <div className="shortcuts-dropdown-menu">
                    <button className="shortcut-menu-item" onClick={() => sendShortcut(["control", "alt", "delete"])}>
                      <span>Ctrl + Alt + Del</span>
                    </button>
                    <button className="shortcut-menu-item" onClick={() => sendShortcut(["meta"])}>
                      <span>Win (시작)</span>
                    </button>
                    <button className="shortcut-menu-item" onClick={() => sendShortcut(["meta", "d"])}>
                      <span>Win + D (바탕화면)</span>
                    </button>
                    <button className="shortcut-menu-item" onClick={() => sendShortcut(["alt", "tab"])}>
                      <span>Alt + Tab</span>
                    </button>
                  </div>
                )}
              </div>

              {/* 전체화면 */}
              {onToggleFullscreen && (
                <button className="toolbar-btn" onClick={onToggleFullscreen} title="전체화면">
                  <Maximize2 size={14} />
                </button>
              )}

              {/* 최소화 */}
              <button
                className="toolbar-btn"
                onClick={() => setIsToolbarMinimized(true)}
                title="툴바 접기"
              >
                <ChevronUp size={14} />
              </button>

              {/* 세션 종료 */}
              {onClose && (
                <button
                  type="button"
                  className="btn-main btn-danger-soft"
                  style={{ padding: "5px 10px", fontSize: "0.8rem" }}
                  onClick={onClose}
                  title="원격 세션 종료"
                >
                  <Power size={13} />
                  <span>종료</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 비디오 래퍼 & 라이브 스트림 */}
      <div
        className="video-wrapper"
        tabIndex={0}
        onContextMenu={(e) => {
          e.preventDefault(); // 오른쪽 클릭은 onPointerDown/Up에서 이미 보냈다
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
          remoteView.pointerMoved(e);
          handleRemoteInput(e as any, "mousemove");
        }}
        onPointerLeave={remoteView.pointerLeft}
        onWheel={handleWheel}
        style={{ cursor: showVirtualCursor ? "none" : "default" }}
      >
        <video
          ref={(el) => {
            videoRef.current = el;
            if (el && session.remoteStream && el.srcObject !== session.remoteStream) {
              el.srcObject = session.remoteStream;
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
          style={{ cursor: showVirtualCursor ? "none" : "default", pointerEvents: "none", objectFit: fitMode === "actual" ? "contain" : fitMode }}
        />

        {/* 🎯 선명한 원격 가상 마우스 커서 오버레이 */}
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
                  left: "-6px",
                  top: "-6px",
                  width: "28px",
                  height: "28px",
                  borderRadius: "50%",
                  border: "2px solid #38bdf8",
                  animation: "ping 0.4s cubic-bezier(0, 0, 0.2, 1) infinite",
                  opacity: 0.8,
                }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
};
