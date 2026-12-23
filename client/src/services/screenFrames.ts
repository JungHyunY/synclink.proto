import { convertFileSrc } from "@tauri-apps/api/core";

/** 앞의 8바이트는 너비와 높이, 그 뒤는 NV12 데이터다. src-tauri/src/capture가 보낸다. */
const HEADER_BYTES = 8;
const RETRY_MS = 500;
/** 화면이 그대로여도 1초마다 응답이 온다. 이만큼 없으면 응답을 놓친 것이다. */
const ANSWER_LIMIT_MS = 3000;

/** 캡처한 화면을 받는 대로 캔버스에 그린다. `signal`이 취소될 때까지 돈다. */
export async function drawScreenFrames(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const context = canvas.getContext("2d")!;
  while (!signal.aborted) {
    try {
      const frame = await requestFrame(convertFileSrc("next", "frame"), signal, ANSWER_LIMIT_MS);
      if (frame) drawFrame(canvas, context, frame);
      else context.drawImage(canvas, 0, 0); // 같은 그림을 다시 그려야 막 접속한 게스트도 첫 화면을 받는다
    } catch (err) {
      if (signal.aborted) return;
      console.error("Screen frame error:", err);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}

/** 다음 화면을 받는다. 화면이 그대로면 null, 응답이 없으면 오류다. */
export async function requestFrame(url: string, stop: AbortSignal, limitMs: number): Promise<ArrayBuffer | null> {
  const request = new AbortController();
  const giveUp = () => request.abort();
  const timer = setTimeout(giveUp, limitMs);
  stop.addEventListener("abort", giveUp);
  try {
    const response = await fetch(url, { signal: request.signal });
    return response.status === 204 ? null : await response.arrayBuffer();
  } finally {
    clearTimeout(timer);
    stop.removeEventListener("abort", giveUp);
  }
}

let canUseVideoFrame = typeof VideoFrame !== "undefined"; // macOS 13 이전의 WebKit에는 없다

function drawFrame(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, data: ArrayBuffer) {
  const [width, height] = new Uint32Array(data, 0, 2);
  const bytes = new Uint8Array(data, HEADER_BYTES);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  if (canUseVideoFrame) {
    try {
      drawVideoFrame(context, bytes, width, height);
      return;
    } catch (err) {
      canUseVideoFrame = false;
      console.warn("VideoFrame failed, converting frames in script:", err);
    }
  }
  context.putImageData(new ImageData(nv12ToRgba(bytes, width, height), width, height), 0, 0);
}

function drawVideoFrame(context: CanvasRenderingContext2D, bytes: Uint8Array<ArrayBuffer>, width: number, height: number) {
  const frame = new VideoFrame(bytes, {
    format: "NV12",
    codedWidth: width,
    codedHeight: height,
    timestamp: Math.round(performance.now() * 1000),
    colorSpace: { matrix: "bt709", primaries: "bt709", transfer: "bt709", fullRange: false },
  });
  context.drawImage(frame, 0, 0);
  frame.close();
}

export function nv12ToRgba(bytes: Uint8Array, width: number, height: number) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const chroma = width * height;
  for (let row = 0, out = 0; row < height; row++) {
    for (let column = 0; column < width; column++, out += 4) {
      const pair = chroma + (row >> 1) * width + (column & ~1);
      const y = (bytes[row * width + column] - 16) * 1.1644;
      const u = bytes[pair] - 128;
      const v = bytes[pair + 1] - 128;
      rgba[out] = y + 1.7927 * v;
      rgba[out + 1] = y - 0.2132 * u - 0.5329 * v;
      rgba[out + 2] = y + 2.1124 * u;
      rgba[out + 3] = 255;
    }
  }
  return rgba;
}
