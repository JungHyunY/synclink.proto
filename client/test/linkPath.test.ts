import assert from "node:assert/strict";
import { test } from "node:test";
import { usesRelay } from "../src/services/linkPath.ts";

const stats = (local: string, remote: string, extra: object[] = [{ id: "T", type: "transport", selectedCandidatePairId: "P" }]) =>
  new Map<string, any>(
    [
      { id: "L", type: "local-candidate", candidateType: local },
      { id: "R", type: "remote-candidate", candidateType: remote },
      { id: "P", type: "candidate-pair", localCandidateId: "L", remoteCandidateId: "R", nominated: true, state: "succeeded" },
      ...extra,
    ].map((entry: any) => [entry.id, entry]),
  );

test("a relay on either side means the session goes through the server", () => {
  assert.equal(usesRelay(stats("relay", "srflx")), true);
  assert.equal(usesRelay(stats("prflx", "relay")), true);
});

test("a direct connection does not use the relay", () => {
  assert.equal(usesRelay(stats("host", "prflx")), false);
});

test("without a transport entry the pair in use decides", () => {
  assert.equal(usesRelay(stats("relay", "host", [])), true);
  assert.equal(usesRelay(stats("host", "host", [])), false);
});

test("an unused relay pair does not count", () => {
  const unused = [
    { id: "T", type: "transport", selectedCandidatePairId: "P" },
    { id: "L2", type: "local-candidate", candidateType: "relay" },
    { id: "P2", type: "candidate-pair", localCandidateId: "L2", remoteCandidateId: "R", nominated: false, state: "succeeded" },
  ];
  assert.equal(usesRelay(stats("host", "host", unused)), false);
});

test("before a path is chosen nothing is relayed", () => {
  assert.equal(usesRelay(new Map()), false);
});
