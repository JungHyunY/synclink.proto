import assert from "node:assert/strict";
import { test } from "node:test";
import { ControlTurns } from "../src/services/controlTurns.ts";

const turns = (...guests: string[]) => {
  const all = new ControlTurns();
  guests.forEach((guest) => all.join(guest));
  return all;
};

test("nobody controls an empty host", () => assert.equal(turns().controller, null));

test("the newest guest controls", () => assert.equal(turns("a", "b").controller, "b"));

test("control returns to the previous controller when the current one leaves", () => {
  const all = turns("a", "b", "c");
  all.take("a");
  all.leave("a");
  assert.equal(all.controller, "c");
});

test("control stays when a viewer leaves", () => {
  const all = turns("a", "b");
  all.leave("a");
  assert.equal(all.controller, "b");
});

test("a viewer can take control", () => {
  const all = turns("a", "b");
  all.take("a");
  assert.equal(all.controller, "a");
});

test("a guest that is not connected cannot take control", () => {
  const all = turns("a");
  all.take("stranger");
  assert.equal(all.controller, "a");
});

test("releasing gives control back to the previous controller", () => {
  const all = turns("a", "b", "c");
  all.release("c");
  assert.equal(all.controller, "b");
});

test("releasing by a viewer changes nothing", () => {
  const all = turns("a", "b", "c");
  all.release("a");
  assert.equal(all.controller, "c");
});

test("the only guest keeps control even if it releases", () => {
  const all = turns("a");
  all.release("a");
  assert.equal(all.controller, "a");
});
