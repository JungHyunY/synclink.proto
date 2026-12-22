/** 시도 사이의 대기 시간. 서버가 끊긴 호스트를 알아내는 25초보다 길게 이어져야 한다. */
export const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 6000, 6000, 6000, 6000, 6000];
/** 이 시간 안에 연결되지 않은 시도는 실패로 본다. */
export const ATTEMPT_TIMEOUT_MS = 10_000;

interface ReconnectorEvents {
  /** 곧 다시 시도한다. attempt는 1부터 센다. */
  onWaiting: (attempt: number, delayMs: number) => void;
  connect: () => void;
  onGiveUp: () => void;
}

/** 끊긴 세션을 언제 다시 연결할지 정한다. */
export class Reconnector {
  private readonly events: ReconnectorEvents;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private state: "stopped" | "connected" | "waiting" | "trying" = "stopped";
  private attempts = 0;

  constructor(events: ReconnectorEvents) {
    this.events = events;
  }

  /** 끊긴 연결을 되살리는 중인가. */
  get active(): boolean {
    return this.state === "waiting" || this.state === "trying";
  }

  /** 사용자가 새 세션을 시작했다. */
  start(): void {
    this.settle("connected");
  }

  connected(): void {
    if (this.state !== "stopped") this.settle("connected");
  }

  /** 세션이 끝났다. 다시 연결하지 않는다. */
  stop(): void {
    this.settle("stopped");
  }

  /** 연결이 끊겼거나 시도가 거절됐다. */
  lost(): void {
    if (this.state === "stopped" || this.state === "waiting") return;
    const delay = RECONNECT_DELAYS_MS[this.attempts];
    if (delay === undefined) {
      this.stop();
      this.events.onGiveUp();
      return;
    }
    this.attempts += 1;
    this.schedule("waiting", delay, () => {
      this.schedule("trying", ATTEMPT_TIMEOUT_MS, () => this.lost());
      this.events.connect();
    });
    this.events.onWaiting(this.attempts, delay);
  }

  private settle(state: "stopped" | "connected"): void {
    clearTimeout(this.timer);
    this.state = state;
    this.attempts = 0;
  }

  private schedule(state: "waiting" | "trying", ms: number, then: () => void): void {
    clearTimeout(this.timer);
    this.state = state;
    this.timer = setTimeout(then, ms);
  }
}
