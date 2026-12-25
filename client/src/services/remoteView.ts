import { RefObject, useEffect, useState } from "react";
import { FitMode, locate, panAtEdge, pictureBox, Point, wantedWidth } from "./viewFit";

/** 창 크기를 바꾸는 동안 호스트가 화면 크기를 계속 바꾸지 않게 기다리는 시간. */
const SETTLE_MS = 300;

interface RemoteViewOptions {
  video: RefObject<HTMLVideoElement | null>;
  mode: FitMode;
  relayed: boolean;
  send(payload: any): void;
  /** 화면이 밀려 마우스 아래의 원격 위치가 바뀌었다. */
  onPan(at: Point): void;
}

/** 받은 화면을 창에 맞춰 놓고, 창에 필요한 너비를 호스트에 알린다. 화면은 video를 감싼 요소를 채운다. */
class RemoteView {
  options!: RemoteViewOptions;
  private video: HTMLVideoElement | null = null;
  private observer: ResizeObserver | null = null;
  private pan: Point = { x: 0, y: 0 };
  private pointer: Point | null = null;
  private animation = 0;
  private reported = 0;
  private timer?: ReturnType<typeof setTimeout>;

  update(options: RemoteViewOptions) {
    this.options = options;
    const video = options.video.current;
    if (video !== this.video) {
      this.detach();
      if (video?.parentElement) this.attach(video);
    }
    this.layout();
  }

  detach() {
    this.observer?.disconnect();
    this.video?.removeEventListener("resize", this.layout);
    this.video?.removeEventListener("loadedmetadata", this.onNewStream);
    window.removeEventListener("resize", this.layout);
    clearTimeout(this.timer);
    this.pointerLeft();
    this.video = null;
    this.reported = 0;
  }

  /** 창 안의 마우스 위치에 해당하는 원격 화면의 위치(0~1). */
  locate({ clientX, clientY }: { clientX: number; clientY: number }): Point | null {
    const area = this.video?.parentElement?.getBoundingClientRect();
    if (!area?.width || !area.height) return null;
    return locate(this.box(), { x: clientX - area.left, y: clientY - area.top });
  }

  /** 실제 크기로 볼 때 마우스가 가장자리에 있으면 화면을 민다. */
  pointerMoved({ clientX, clientY }: { clientX: number; clientY: number }) {
    if (this.mode !== "actual" || !this.video) return;
    const area = this.video.parentElement!.getBoundingClientRect();
    this.pointer = { x: clientX - area.left, y: clientY - area.top };
    if (!this.animation) this.animate(performance.now());
  }

  pointerLeft = () => {
    this.pointer = null;
    cancelAnimationFrame(this.animation);
    this.animation = 0;
  };

  /** 중계 중에는 작게 줄인 화면이 오므로 실제 크기로 볼 수 없다. */
  private get mode(): FitMode {
    return this.options.relayed && this.options.mode === "actual" ? "contain" : this.options.mode;
  }

  private get viewSize() {
    const { clientWidth: width, clientHeight: height } = this.video!.parentElement!;
    return { width, height };
  }

  private get videoSize() {
    return { width: this.video!.videoWidth || 1920, height: this.video!.videoHeight || 1080 };
  }

  private box() {
    return pictureBox(this.mode, this.viewSize, this.videoSize, window.devicePixelRatio, this.pan);
  }

  private attach(video: HTMLVideoElement) {
    this.video = video;
    this.observer = new ResizeObserver(this.layout);
    this.observer.observe(video.parentElement!);
    video.addEventListener("resize", this.layout);
    video.addEventListener("loadedmetadata", this.onNewStream);
    window.addEventListener("resize", this.layout); // 배율이 다른 모니터로 옮겼을 때
  }

  /** 다시 연결하면 호스트는 이 창의 크기를 모른다. */
  private onNewStream = () => {
    this.reported = 0;
    this.layout();
  };

  private layout = () => {
    if (!this.video?.isConnected || !this.viewSize.width) return;
    const { style } = this.video;
    if (this.mode === "actual") {
      const box = this.box();
      const area = this.video.parentElement!.getBoundingClientRect();
      const ratio = window.devicePixelRatio;
      // 화면 픽셀에 정확히 맞춰야 글자가 흐려지지 않는다.
      const snap = (value: number, origin: number) => `${Math.round((value + origin) * ratio) / ratio - origin}px`;
      Object.assign(style, {
        position: "absolute",
        left: snap(box.left, area.left),
        top: snap(box.top, area.top),
        width: `${box.width}px`,
        height: `${box.height}px`,
        maxWidth: "none",
      });
    } else {
      Object.assign(style, { position: "", left: "", top: "", width: "", height: "", maxWidth: "" });
      this.pan = { x: 0, y: 0 };
    }
    this.report();
  };

  private report() {
    const video = this.video!;
    const size = { width: video.videoWidth, height: video.videoHeight };
    const width = wantedWidth(this.mode, this.viewSize, size, window.devicePixelRatio, this.options.relayed);
    clearTimeout(this.timer);
    // 영상의 가로세로는 짝수로 맞춰져 비율이 조금씩 달라진다. 그 차이로 요청을 되풀이하지 않는다.
    if (!size.width || Math.abs(width - this.reported) <= 2) return;
    this.timer = setTimeout(() => {
      this.reported = width;
      this.options.send({ type: "view-size", width });
    }, SETTLE_MS);
  }

  private animate(last: number) {
    this.animation = requestAnimationFrame((now) => {
      this.animation = 0;
      if (!this.pointer || !this.video || this.mode !== "actual") return;
      const { width, height } = this.box();
      const next = panAtEdge(this.pan, this.pointer, this.viewSize, { width, height }, Math.min(0.05, (now - last) / 1000));
      if (next.x !== this.pan.x || next.y !== this.pan.y) {
        this.pan = next;
        this.layout();
        this.options.onPan(locate(this.box(), this.pointer));
      } else if (now > last) {
        return; // 가장자리가 아니거나 끝까지 밀었다
      }
      this.animate(now);
    });
  }
}

export function useRemoteView(options: RemoteViewOptions) {
  const [view] = useState(() => new RemoteView());
  view.options = options;
  useEffect(() => view.update(options));
  useEffect(() => () => view.detach(), [view]);
  return view;
}
