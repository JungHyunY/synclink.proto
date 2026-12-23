import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_PIN, generatePin } from "../src/services/pin.ts";

test("a new PIN has six digits", () => {
  for (let i = 0; i < 1000; i++) assert.match(generatePin(), /^\d{6}$/);
});

test("new PINs differ from each other", () => {
  assert.ok(new Set(Array.from({ length: 1000 }, generatePin)).size > 990);
});

test("the old shared default is still recognised", () => {
  assert.equal(DEFAULT_PIN, "1234");
});
