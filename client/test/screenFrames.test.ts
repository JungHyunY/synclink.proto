import assert from "node:assert/strict";
import { test } from "node:test";
import { nv12ToRgba, requestFrame } from "../src/services/screenFrames.ts";

const picture = (y: number, u: number, v: number) => new Uint8Array([y, y, y, y, u, v]);
const firstPixel = (bytes: Uint8Array) => [...nv12ToRgba(bytes, 2, 2).slice(0, 4)];

test("white, black and red keep their color", () => {
  assert.deepEqual(firstPixel(picture(235, 128, 128)), [255, 255, 255, 255]);
  assert.deepEqual(firstPixel(picture(16, 128, 128)), [0, 0, 0, 255]);
  const [r, g, b] = firstPixel(picture(63, 102, 240));
  assert.ok(r >= 252 && g <= 3 && b <= 3, `red became ${r},${g},${b}`);
});

test("each 2x2 block uses its own color", () => {
  const rgba = nv12ToRgba(new Uint8Array([...new Array(8).fill(63), 102, 240, 128, 128]), 4, 2);
  assert.ok(rgba[0] > 250 && rgba[1] < 5, "left is red");
  assert.ok(rgba[8] === rgba[9] && rgba[9] === rgba[10], "right is gray");
});

const never = (_url: unknown, options?: RequestInit) =>
  new Promise<Response>((_, reject) => options!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));

test("a request that gets no answer is given up, so the next one can start", async (t) => {
  t.mock.method(globalThis, "fetch", never);
  await assert.rejects(requestFrame("frame:next", new AbortController().signal, 20));
});

test("stopping the capture ends a waiting request at once", async (t) => {
  t.mock.method(globalThis, "fetch", never);
  const stop = new AbortController();
  const waiting = assert.rejects(requestFrame("frame:next", stop.signal, 60_000));
  stop.abort();
  await waiting;
});

test("an unchanged screen is reported as no frame", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  assert.equal(await requestFrame("frame:next", new AbortController().signal, 1000), null);
});

test("a frame arrives as its bytes", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(new Uint8Array([1, 2, 3])));
  assert.deepEqual(new Uint8Array((await requestFrame("frame:next", new AbortController().signal, 1000))!), new Uint8Array([1, 2, 3]));
});
