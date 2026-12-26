import assert from "node:assert/strict";
import { test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import { fetchClaims, publishClaim } from "../../js/nostr.js";
import { startRelay } from "../e2e/relay.mjs";

const claim = { launcher: "0x" + "ab".repeat(20), box: 1, recipient: "0x" + "cd".repeat(20), proof: "0x" + "12".repeat(1152) };

test("a claim goes out and comes back, from whichever relay is alive", async () => {
  const relay = startRelay(8551), relays = ["ws://127.0.0.1:8559", relay.url];
  try {
    assert.equal(await publishClaim(97, claim, relays), 1);
    assert.equal(await publishClaim(97, claim, relays), 1);
    assert.deepEqual(await fetchClaims(97, 0, relays), [claim], "the same claim twice counts once");
    assert.deepEqual(await fetchClaims(56, 0, relays), [], "another chain, another topic");
    const [a, b] = relay.notes;
    assert.notEqual(a.pubkey, b.pubkey, "a fresh key signs each note");
    assert.ok(schnorr.verify(hexToBytes(a.sig), hexToBytes(a.id), hexToBytes(a.pubkey)));
  } finally { relay.close(); }
});

test("whatever else people write there is left alone", async () => {
  const relay = startRelay(8552), tags = [["t", "long-straw-97"]];
  try {
    for (const content of ["", "[]", "null", '{"launcher":1}', JSON.stringify({ ...claim, box: -1 }), JSON.stringify({ ...claim, proof: "0x12" }), JSON.stringify({ ...claim, recipient: "you" })]) {
      relay.notes.push({ tags, content });
    }
    assert.deepEqual(await fetchClaims(97, 0, [relay.url]), []);
  } finally { relay.close(); }
});
