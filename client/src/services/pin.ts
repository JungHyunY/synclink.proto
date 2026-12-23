/** 예전 버전이 모든 기기에 똑같이 넣던 PIN. 지금도 이 값이면 바꾸라고 알린다. */
export const DEFAULT_PIN = "1234";

/** 기기마다 다른 여섯 자리 PIN을 만든다. */
export function generatePin(): string {
  const limit = 4_294_000_000; // 나머지 연산이 한쪽으로 치우치지 않도록 1,000,000의 배수까지만 쓴다
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value);
  while (value[0] >= limit);
  return String(value[0] % 1_000_000).padStart(6, "0");
}
