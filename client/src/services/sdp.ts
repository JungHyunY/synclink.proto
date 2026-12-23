// WebRTC Cross-Platform H.264 SDP 우선 협상 유틸리티 (macOS WebKit <-> Windows Chromium 호환성 보장)
export function preferH264(sdp: string): string {
  if (!sdp) return sdp;
  const lines = sdp.split(/\r\n|\n/);
  const mVideoIndex = lines.findIndex((l) => l.startsWith("m=video "));
  if (mVideoIndex === -1) return sdp;

  const mLine = lines[mVideoIndex];
  const parts = mLine.split(" ");
  if (parts.length <= 3) return sdp;

  const header = parts.slice(0, 3); // ["m=video", port, proto]
  const payloadTypes = parts.slice(3);

  // H264 payload types 찾기
  const h264Payloads: string[] = [];
  const otherPayloads: string[] = [];

  for (const pt of payloadTypes) {
    const isH264 = lines.some(
      (l) => l.startsWith(`a=rtpmap:${pt} H264/`) || l.startsWith(`a=rtpmap:${pt} h264/`)
    );
    if (isH264) {
      h264Payloads.push(pt);
    } else {
      otherPayloads.push(pt);
    }
  }

  if (h264Payloads.length === 0) return sdp;

  // H264 코덱을 m=video 헤더의 최우선 순위로 재배치
  lines[mVideoIndex] = `${header.join(" ")} ${[...h264Payloads, ...otherPayloads].join(" ")}`;
  return lines.join("\r\n");
}
