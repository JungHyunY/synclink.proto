import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { ATTEMPT_TIMEOUT_MS, RECONNECT_DELAYS_MS, Reconnector } from "../src/services/reconnector.ts";

let log: string[];
let session: Reconnector;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  log = [];
  session = new Reconnector({
    onWaiting: (attempt) => log.push(`wait ${attempt}`),
    connect: () => log.push("connect"),
    onGiveUp: () => log.push("give up"),
  });
  session.start();
});

test("tries again after the first delay", () => {
  session.lost();
  mock.timers.tick(RECONNECT_DELAYS_MS[0] - 1);
  assert.deepEqual(log, ["wait 1"]);
  mock.timers.tick(1);
  assert.deepEqual(log, ["wait 1", "connect"]);
});

test("several reports of one loss start only one attempt", () => {
  session.lost();
  session.lost();
  mock.timers.tick(RECONNECT_DELAYS_MS[0]);
  assert.deepEqual(log, ["wait 1", "connect"]);
});

test("does nothing when the connection comes back by itself", () => {
  session.lost();
  session.connected();
  mock.timers.tick(600_000);
  assert.deepEqual(log, ["wait 1"]);
  assert.equal(session.active, false);
});

test("a refused attempt goes on to the next one", () => {
  session.lost();
  mock.timers.tick(RECONNECT_DELAYS_MS[0]);
  session.lost();
  assert.deepEqual(log, ["wait 1", "connect", "wait 2"]);
});

test("an attempt without any answer goes on to the next one", () => {
  session.lost();
  mock.timers.tick(RECONNECT_DELAYS_MS[0]);
  mock.timers.tick(ATTEMPT_TIMEOUT_MS);
  assert.deepEqual(log, ["wait 1", "connect", "wait 2"]);
});

test("keeps trying longer than the server needs to drop a dead host", () => {
  const serverNoticesAfterMs = 25_000;
  assert.ok(RECONNECT_DELAYS_MS.reduce((sum, ms) => sum + ms) > serverNoticesAfterMs + 10_000);
});

test("gives up once after the last attempt", () => {
  session.lost();
  mock.timers.tick(3_600_000);
  for (let i = 0; i < 50; i++) mock.timers.tick(ATTEMPT_TIMEOUT_MS);
  assert.equal(log.filter((l) => l === "connect").length, RECONNECT_DELAYS_MS.length);
  assert.equal(log.filter((l) => l === "give up").length, 1);
  assert.equal(log.at(-1), "give up");
});

test("starts over after a successful connection", () => {
  session.lost();
  mock.timers.tick(RECONNECT_DELAYS_MS[0]);
  session.connected();
  session.lost();
  assert.equal(log.at(-1), "wait 1");
});

test("never reconnects a session that the user ended", () => {
  session.lost();
  session.stop();
  mock.timers.tick(600_000);
  session.lost();
  mock.timers.tick(600_000);
  assert.deepEqual(log, ["wait 1"]);
});
