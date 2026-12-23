import assert from "node:assert/strict";
import { test } from "node:test";
import { localEndpoint, movedTo } from "../src/services/otherNetworks.ts";

const HOST = "candidate:115058649 1 udp 2113937151 192.168.0.7 57892 typ host generation 0 ufrag zTuT network-cost 999";

test("reads the local address of a direct UDP candidate", () => {
  assert.deepEqual(localEndpoint(HOST), { address: "192.168.0.7", port: 57892 });
});

test("ignores candidates that are not a local IPv4 UDP address", () => {
  assert.equal(localEndpoint(HOST.replace("typ host", "typ srflx raddr 192.168.0.7 rport 1")), null);
  assert.equal(localEndpoint(HOST.replace("udp", "tcp")), null);
  assert.equal(localEndpoint(HOST.replace("192.168.0.7", "17d9b1f3-c50e-4260-adda-895ae57452bc.local")), null);
  assert.equal(localEndpoint(HOST.replace("192.168.0.7", "fe80::1")), null);
  assert.equal(localEndpoint(""), null);
});

test("offers the same candidate at another address, after the direct one", () => {
  const moved = movedTo(HOST, { address: "100.64.0.9", port: 40000 }).split(" ");
  assert.deepEqual(moved.slice(4), "100.64.0.9 40000 typ host generation 0 ufrag zTuT network-cost 999".split(" "));
  assert.ok(Number(moved[3]) < 2113937151 && Number(moved[3]) > 1677729535);
  assert.notEqual(moved[0], "candidate:115058649");
});
