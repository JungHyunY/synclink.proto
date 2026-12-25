import assert from "node:assert/strict";
import { test } from "node:test";
import { captureWidth } from "../src/services/viewWidth.ts";

test("captures for the guest with the largest view", () => {
  assert.equal(captureWidth([1280, 2560]), 2560);
  assert.equal(captureWidth([900]), 900);
});

test("a guest that never told its size gets full HD", () => {
  assert.equal(captureWidth([900, undefined]), 1920);
  assert.equal(captureWidth([]), 1920);
});
