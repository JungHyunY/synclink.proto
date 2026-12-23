import assert from "node:assert/strict";
import { test } from "node:test";
import { nv12ToRgba } from "../src/services/screenFrames.ts";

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
