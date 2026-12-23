/** 호스트가 알려 주는 상태. `reason`은 요청 없이 풀렸거나 가리지 못했을 때만 있다. */
export interface CoverState {
  covered: boolean;
  reason?: "failed" | "released";
}

export type CoverProblem = "failed" | "released" | "no-answer";

export const COVER_PROBLEMS: Record<CoverProblem, { title: string; message: string }> = {
  failed: {
    title: "화면을 가리지 못했습니다",
    message: "상대 기기의 모니터를 모두 가리지 못해 화면 가림을 껐습니다. 현장에서 화면이 그대로 보입니다.",
  },
  released: {
    title: "화면 가림이 풀렸습니다",
    message: "상대 기기에서 Ctrl+Alt+Esc를 눌러 화면 가림을 풀었습니다. 현장에서 화면이 보입니다.",
  },
  "no-answer": {
    title: "화면 가림을 확인할 수 없습니다",
    message: "상대 기기가 화면이 가려졌는지 알려 주지 않아 화면 가림을 껐습니다. 상대 기기의 SyncLink를 최신 버전으로 업데이트해 주세요.",
  },
};

export const SCREEN_COVER_TITLE = "현장 모니터 화면 가리기 (현장에서 Ctrl+Alt+Esc를 누르면 풀립니다)";

const ANSWER_MS = 4000;

interface CoverHandlers {
  send(enabled: boolean): void;
  onCovered(covered: boolean): void;
  onProblem(problem: CoverProblem): void;
}

/** 상대 기기의 화면 가림. 가려졌는지는 상대 기기가 알려 준 것만 믿는다. */
export class ScreenCover {
  covered = false;
  /** 이 게스트가 가림을 켰고 아직 끄지 않았다. 다시 연결되면 다시 가린다. */
  private wanted = false;
  private linkWasLost = false;
  private asked: { enabled: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

  private handlers: CoverHandlers;
  private answerMs: number;

  constructor(handlers: CoverHandlers, answerMs = ANSWER_MS) {
    this.handlers = handlers;
    this.answerMs = answerMs;
  }

  toggle() {
    this.ask(!this.covered);
  }

  /** 연결이 끊겨 상대 기기의 상태를 알 수 없다. 보기만 하던 게스트는 다시 가리지 않는다. */
  linkLost(viewOnly: boolean) {
    this.settle();
    this.linkWasLost = true;
    if (viewOnly) this.wanted = false;
    this.update(false);
  }

  sessionEnded() {
    this.settle();
    this.wanted = false;
    this.linkWasLost = false;
    this.update(false);
  }

  received({ covered, reason }: CoverState) {
    const linkWasLost = this.linkWasLost;
    this.linkWasLost = false;
    if (linkWasLost && !covered && this.wanted) {
      this.ask(true);
      return;
    }
    // 켜 달라고 한 뒤에 온, 이유 없는 "꺼짐"은 요청하기 전의 상태다.
    if (this.asked?.enabled && !covered && !reason) return;
    this.settle();
    if (!covered) this.wanted = false;
    this.update(covered);
    if (reason) this.handlers.onProblem(reason);
  }

  private ask(enabled: boolean) {
    this.settle();
    this.wanted = enabled;
    this.asked = { enabled, timer: setTimeout(() => this.giveUp(), this.answerMs) };
    this.handlers.send(enabled);
  }

  /** 답하지 않는 예전 버전의 호스트다. 켜진 척하지 않고 끈다. */
  private giveUp() {
    this.asked = null;
    this.wanted = false;
    this.handlers.send(false);
    this.update(false);
    this.handlers.onProblem("no-answer");
  }

  private settle() {
    clearTimeout(this.asked?.timer);
    this.asked = null;
  }

  private update(covered: boolean) {
    if (this.covered === covered) return;
    this.covered = covered;
    this.handlers.onCovered(covered);
  }
}
