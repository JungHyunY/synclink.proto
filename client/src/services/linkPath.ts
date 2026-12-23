export const RELAY_QUALITY_NOTE = "두 기기가 서버 중계로 연결되어 고화질(60fps)을 쓸 수 없습니다";

/** 지금 쓰는 연결 경로가 중계 서버를 거치는가. */
export function usesRelay(stats: Pick<RTCStatsReport, "get" | "forEach">): boolean {
  let used: RTCIceCandidatePairStats | undefined;
  let nominated: RTCIceCandidatePairStats | undefined;
  stats.forEach((entry) => {
    if (entry.type === "transport") used = stats.get(entry.selectedCandidatePairId);
    if (entry.type === "candidate-pair" && entry.nominated && entry.state === "succeeded") nominated = entry;
  });
  const pair = used ?? nominated;
  return [pair?.localCandidateId, pair?.remoteCandidateId].some((id) => id && stats.get(id)?.candidateType === "relay");
}

/** 경로는 연결된 뒤에도 바뀔 수 있으므로 계속 확인한다. 돌려받은 함수를 부르면 멈춘다. */
export function watchRelay(peer: () => RTCPeerConnection | null, onChange: (relayed: boolean) => void): () => void {
  let last = false;
  const timer = setInterval(async () => {
    const current = peer();
    if (current?.connectionState !== "connected") return;
    const relayed = usesRelay(await current.getStats());
    if (relayed !== last && peer() === current) onChange((last = relayed));
  }, 1000);
  return () => clearInterval(timer);
}
