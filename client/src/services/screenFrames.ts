import { convertFileSrc } from "@tauri-apps/api/core";

/** 앞의 8바이트는 너비와 높이, 그 뒤는 NV12 데이터다. src-tauri/src/capture가 보낸다. */
const HEADER_BYTES = 8;
const RETRY_MS = 500;

/** 캡처한 화면을 받는 대로 캔버스에 그린다. `signal`이 취소될 때까지 돈다. */
export async function drawScreenFrames(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const context = canvas.getContext("2d")!;
  while (!signal.aborted) {
    try {
      const response = await fetch(convertFileSrc("next", "frame"), { signal });
      if (response.status === 204) {
        // 화면이 그대로다. 같은 그림을 다시 그려야 막 접속한 게스트도 첫 화면을 받는다.
        context.drawImage(canvas, 0, 0);
      } else {
        drawFrame(canvas, context, await response.arrayBuffer());
      }
    } catch (err) {
      if (signal.aborted) return;
      console.error("Screen frame error:", err);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}

function drawFrame(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, data: ArrayBuffer) {
  const [width, height] = new Uint32Array(data, 0, 2);
  const bytes = new Uint8Array(data, HEADER_BYTES);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  if (typeof VideoFrame === "undefined") {
    // macOS 13 이전의 WebKit
    context.putImageData(new ImageData(nv12ToRgba(bytes, width, height), width, height), 0, 0);
    return;
  }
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
