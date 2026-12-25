import assert from "node:assert/strict";
import { test } from "node:test";
import { clampPan, locate, panAtEdge, pictureBox, wantedWidth } from "../src/services/viewFit.ts";

const NO_PAN = { x: 0, y: 0 };
const fullHd = { width: 1920, height: 1080 };
const mac = { width: 3024, height: 1964 };

test("contain leaves bars at the sides of a taller screen", () => {
  const box = pictureBox("contain", { width: 1000, height: 500 }, { width: 100, height: 100 }, 1, NO_PAN);
  assert.deepEqual(box, { width: 500, height: 500, left: 250, top: 0 });
  assert.deepEqual(locate(box, { x: 500, y: 250 }), { x: 0.5, y: 0.5 });
  assert.deepEqual(locate(box, { x: 100, y: 500 }), { x: 0, y: 1 });
});

test("cover cuts the picture instead of leaving bars", () => {
  const box = pictureBox("cover", { width: 1000, height: 500 }, { width: 100, height: 100 }, 1, NO_PAN);
  assert.deepEqual(box, { width: 1000, height: 1000, left: 0, top: -250 });
  assert.deepEqual(locate(box, { x: 0, y: 0 }), { x: 0, y: 0.25 });
});

test("fill maps the whole area", () => {
  const box = pictureBox("fill", { width: 1000, height: 500 }, { width: 100, height: 100 }, 1, NO_PAN);
  assert.deepEqual(locate(box, { x: 1000, y: 250 }), { x: 1, y: 0.5 });
});

test("actual size draws one remote pixel on one screen pixel", () => {
  const box = pictureBox("actual", fullHd, mac, 1.5, { x: 50, y: 20 });
  assert.equal(box.width, 2016);
  assert.equal(box.left, -50);
  assert.equal(box.top, -20);
});

test("actual size centers a screen smaller than the view", () => {
  const box = pictureBox("actual", fullHd, { width: 1280, height: 720 }, 1, { x: 300, y: 300 });
  assert.deepEqual(box, { width: 1280, height: 720, left: 320, top: 180 });
});

test("pan stops at the edges of the picture", () => {
  assert.deepEqual(clampPan({ x: 9999, y: -5 }, fullHd, mac), { x: 1104, y: 0 });
});

test("the view moves only while the mouse is near an edge", () => {
  const start = { x: 500, y: 400 };
  assert.deepEqual(panAtEdge(start, { x: 960, y: 540 }, fullHd, mac, 0.1), start);
  assert.deepEqual(panAtEdge(start, { x: 1920, y: 540 }, fullHd, mac, 0.1), { x: 640, y: 400 });
  assert.deepEqual(panAtEdge(start, { x: 960, y: 0 }, fullHd, mac, 0.1), { x: 500, y: 260 });
});

test("every corner of the remote screen can be reached at actual size", () => {
  let pan = NO_PAN;
  for (let i = 0; i < 100; i++) pan = panAtEdge(pan, { x: 1919, y: 1079 }, fullHd, mac, 0.016);
  const at = locate(pictureBox("actual", fullHd, mac, 1, pan), { x: 1919, y: 1079 });
  assert.ok(at.x > 0.999 && at.y > 0.999, JSON.stringify(at));
});

test("asks for exactly the pixels it draws", () => {
  assert.equal(wantedWidth("contain", fullHd, { width: 1920, height: 1246 }, 1, false), 1664);
  assert.equal(wantedWidth("contain", { width: 1000, height: 900 }, fullHd, 1.5, false), 1500);
  assert.equal(wantedWidth("cover", { width: 1000, height: 500 }, { width: 100, height: 100 }, 1, false), 1000);
  assert.equal(wantedWidth("fill", { width: 500, height: 500 }, { width: 200, height: 100 }, 1, false), 1000);
});

test("limits the width by mode and by relay", () => {
  const big = { width: 3840, height: 2160 };
  assert.equal(wantedWidth("contain", big, big, 1, false), 2560);
  assert.equal(wantedWidth("actual", fullHd, mac, 1, false), 3840);
  assert.equal(wantedWidth("actual", fullHd, mac, 1, true), 1280);
  assert.equal(wantedWidth("contain", { width: 900, height: 600 }, { width: 0, height: 0 }, 1, true), 900);
});
