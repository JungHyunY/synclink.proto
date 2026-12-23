import assert from "node:assert/strict";
import { test } from "node:test";
import { ScreenCover } from "../src/services/screenCover.ts";

function guest(answerMs = 1000) {
  const sent: boolean[] = [], shown: boolean[] = [], problems: string[] = [];
  const cover = new ScreenCover(
    { send: (e) => sent.push(e), onCovered: (c) => shown.push(c), onProblem: (p) => problems.push(p) },
    answerMs,
  );
  return { cover, sent, shown, problems };
}

/** 상대 기기를 가린 상태까지 간다. */
function covering() {
  const g = guest();
  g.cover.received({ covered: false });
  g.cover.toggle();
  g.cover.received({ covered: true });
  return g;
}

test("the button turns on only when the host says it is covered", () => {
  const { cover, sent, shown } = guest();
  cover.toggle();
  assert.deepEqual([sent, shown, cover.covered], [[true], [], false]);
  cover.received({ covered: true });
  assert.deepEqual([shown, cover.covered], [[true], true]);
  cover.toggle();
  cover.received({ covered: false });
  assert.deepEqual([sent, shown], [[true, false], [true, false]]);
});

test("a host that cannot cover its screen is reported", () => {
  const { cover, problems } = guest();
  cover.toggle();
  cover.received({ covered: false, reason: "failed" });
  assert.deepEqual([cover.covered, problems], [false, ["failed"]]);
});

test("a host that does not answer is turned off and reported", async () => {
  const { cover, sent, problems } = guest(5);
  cover.toggle();
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual([cover.covered, sent, problems], [false, [true, false], ["no-answer"]]);
});

test("the screen is covered again after reconnecting", () => {
  const { cover, sent, shown } = covering();
  cover.linkLost(false);
  cover.linkLost(false); // 다시 연결을 시도할 때마다 불린다
  assert.equal(cover.covered, false);
  cover.received({ covered: false });
  cover.received({ covered: false }); // 채널이 둘이라 같은 상태가 두 번 온다
  cover.received({ covered: true });
  assert.deepEqual([sent, shown], [[true, true], [true, false, true]]);
});

test("a host that stayed covered is not asked again", () => {
  const { cover, sent } = covering();
  cover.linkLost(false);
  cover.received({ covered: true });
  assert.deepEqual([cover.covered, sent], [true, [true]]);
});

test("nothing is covered again once it was released on site, turned off by someone else, or ended", () => {
  const ways: ((cover: ScreenCover) => void)[] = [
    (cover) => cover.received({ covered: false, reason: "released" }),
    (cover) => cover.received({ covered: false }),
    (cover) => cover.sessionEnded(),
    (cover) => cover.linkLost(true),
  ];
  for (const stop of ways) {
    const { cover, sent } = covering();
    stop(cover);
    cover.linkLost(false);
    cover.received({ covered: false });
    assert.deepEqual([cover.covered, sent], [false, [true]]);
  }
});

test("a cover turned on by another guest is shown", () => {
  const { cover, sent } = guest();
  cover.received({ covered: true });
  assert.deepEqual([cover.covered, sent], [true, []]);
});
