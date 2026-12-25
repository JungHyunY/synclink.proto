/** contain: 비율 맞춤, fill: 늘려 채움, cover: 비율을 지키며 채움, actual: 원격 화면 1픽셀을 이 화면 1픽셀로. */
export type FitMode = "contain" | "fill" | "cover" | "actual";

/** 누를 때마다 다음 방식으로 바뀐다. */
export const FIT_MODES: Record<FitMode, { label: string; title: string; next: FitMode }> = {
  contain: { label: "비율", title: "비율 맞춤 (전체 표시)", next: "fill" },
  fill: { label: "채움", title: "화면 채우기 (여백 없이 꽉 채움)", next: "cover" },
  cover: { label: "확대", title: "영역 확대 (비율 유지 중앙 확대)", next: "actual" },
  actual: { label: "1:1", title: "실제 크기 (마우스를 가장자리로 밀면 화면이 움직입니다)", next: "contain" },
};

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** 보기 영역 안에서 원격 화면 전체가 놓이는 자리(CSS 픽셀). 영역 밖으로 나갈 수 있다. */
export interface Box extends Size {
  left: number;
  top: number;
}

/** 원격 화면을 보낼 때의 최대 너비. 이보다 크면 압축이 밀려 장면 수가 크게 준다. */
const FITTED_MAX_WIDTH = 2560;
const ACTUAL_MAX_WIDTH = 3840;
const RELAYED_MAX_WIDTH = 1280;

/** 마우스가 가장자리에서 이 거리 안에 오면 화면이 움직인다. */
const EDGE = 48;
const PAN_SPEED = 1400; // 초당 CSS 픽셀

const usable = (size: Size) => size.width > 0 && size.height > 0;

/** `pan`은 실제 크기로 볼 때 왼쪽 위에서 밀려난 거리다. */
export function pictureBox(mode: FitMode, view: Size, video: Size, pixelRatio: number, pan: Point): Box {
  if (mode === "actual") {
    const size = { width: video.width / pixelRatio, height: video.height / pixelRatio };
    const { x, y } = clampPan(pan, view, size);
    return {
      ...size,
      left: size.width > view.width ? -x : (view.width - size.width) / 2,
      top: size.height > view.height ? -y : (view.height - size.height) / 2,
    };
  }
  let { width, height } = view;
  const ratio = video.width / video.height;
  const wider = view.width / view.height > ratio;
  if (mode !== "fill") {
    if (wider === (mode === "contain")) width = view.height * ratio;
    else height = view.width / ratio;
  }
  return { width, height, left: (view.width - width) / 2, top: (view.height - height) / 2 };
}

/** 보기 영역의 한 점을 원격 화면의 위치(0~1)로 바꾼다. */
export function locate(box: Box, { x, y }: Point): Point {
  const within = (value: number) => Math.max(0, Math.min(1, value));
  return { x: within((x - box.left) / box.width), y: within((y - box.top) / box.height) };
}

export function clampPan(pan: Point, view: Size, picture: Size): Point {
  const within = (value: number, room: number) => Math.max(0, Math.min(Math.max(0, room), value));
  return { x: within(pan.x, picture.width - view.width), y: within(pan.y, picture.height - view.height) };
}

/** 마우스가 가장자리에 있으면 그쪽으로 민 새 위치. 가장자리에 가까울수록 빠르다. */
export function panAtEdge(pan: Point, pointer: Point, view: Size, picture: Size, seconds: number): Point {
  const push = (at: number, length: number) => {
    const edge = Math.min(EDGE, length / 4);
    if (at < edge) return -Math.min(1, (edge - at) / edge);
    if (at > length - edge) return Math.min(1, (at - length + edge) / edge);
    return 0;
  };
  const step = PAN_SPEED * seconds;
  return clampPan(
    { x: pan.x + push(pointer.x, view.width) * step, y: pan.y + push(pointer.y, view.height) * step },
    view,
    picture,
  );
}

/** 호스트에 요청할 화면 너비(실제 픽셀). 아직 영상 크기를 모르면 보기 영역의 너비로 정한다. */
export function wantedWidth(mode: FitMode, view: Size, video: Size, pixelRatio: number, relayed: boolean): number {
  const most = relayed ? RELAYED_MAX_WIDTH : mode === "actual" ? ACTUAL_MAX_WIDTH : FITTED_MAX_WIDTH;
  if (mode === "actual") return most;
  const drawn = usable(video) ? pictureBox(mode, view, video, 1, { x: 0, y: 0 }).width : view.width;
  // 늘려 채우면 가로와 세로의 배율이 다르므로 더 크게 늘어나는 쪽에 맞춘다.
  const needed = mode === "fill" && usable(video) ? Math.max(drawn, view.height * (video.width / video.height)) : drawn;
  return Math.min(most, Math.round(needed * pixelRatio));
}
