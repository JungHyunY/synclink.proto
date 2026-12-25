/** contain: 비율 맞춤, fill: 늘려 채움, cover: 비율을 지키며 채움. */
export type FitMode = "contain" | "fill" | "cover";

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

export function pictureBox(mode: FitMode, view: Size, video: Size): Box {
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
