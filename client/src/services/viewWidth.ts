/** 필요한 너비를 알려 주지 않는 예전 버전의 게스트에게 보내는 너비. */
const DEFAULT_WIDTH = 1920;

/** 게스트마다 알려 준 너비 가운데 가장 큰 것. 화면은 한 번만 캡처해 모두에게 보내기 때문이다. */
export function captureWidth(wanted: (number | undefined)[]): number {
  return wanted.length ? Math.max(...wanted.map((width) => width || DEFAULT_WIDTH)) : DEFAULT_WIDTH;
}
