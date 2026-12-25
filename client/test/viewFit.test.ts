import assert from "node:assert/strict";
import { test } from "node:test";
import { locate, pictureBox } from "../src/services/viewFit.ts";

test("contain leaves bars at the sides of a taller screen", () => {
  const box = pictureBox("contain", { width: 1000, height: 500 }, { width: 100, height: 100 });
  assert.deepEqual(box, { width: 500, height: 500, left: 250, top: 0 });
  assert.deepEqual(locate(box, { x: 500, y: 250 }), { x: 0.5, y: 0.5 });
  assert.deepEqual(locate(box, { x: 100, y: 500 }), { x: 0, y: 1 });
});

test("cover cuts the picture instead of leaving bars", () => {
  const box = pictureBox("cover", { width: 1000, height: 500 }, { width: 100, height: 100 });
  assert.deepEqual(box, { width: 1000, height: 1000, left: 0, top: -250 });
  assert.deepEqual(locate(box, { x: 0, y: 0 }), { x: 0, y: 0.25 });
});

test("fill maps the whole area", () => {
  const box = pictureBox("fill", { width: 1000, height: 500 }, { width: 100, height: 100 });
  assert.deepEqual(locate(box, { x: 1000, y: 250 }), { x: 1, y: 0.5 });
});
