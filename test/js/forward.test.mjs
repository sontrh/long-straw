import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesToHex, keccak, word } from "../../js/curve.js";
import { comeForward, whoCame } from "../../js/forward.js";
import { randomTicket, strawFor } from "../../js/ticket.js";

const at = { chainId: 97, launcher: "0x3c8ca53ee5661d29d3d3c0732689a4b86947eaf0" }, seed = "0x" + bytesToHex(keccak(word(7)));
const tickets = Array.from({ length: 5 }, () => randomTicket(at)), draw = { ...at, seed, keys: tickets.map(({ key }) => key) };

test("whoever comes forward shows their own straw", () => {
  for (const [number, ticket] of tickets.entries()) {
    assert.deepEqual(whoCame(comeForward(ticket, draw), draw), { number, straw: strawFor(ticket, draw).straw });
  }
  assert.throws(() => comeForward(randomTicket(at), draw), /not in this draw/);
});

test("nobody can come forward with a straw that is not theirs", () => {
  const [mine, theirs] = [comeForward(tickets[1], draw), comeForward(tickets[2], draw)];
  // The number of one, the tag or the answers of the other.
  assert.equal(whoCame(theirs.slice(0, 8) + mine.slice(8), draw), undefined);
  assert.equal(whoCame(mine.slice(0, 8) + theirs.slice(8, 200) + mine.slice(200), draw), undefined);
  assert.equal(whoCame(mine.slice(0, 200) + theirs.slice(200), draw), undefined);
  for (const at of [7, 9, 199, 201, 263, 265, 327]) {
    assert.equal(whoCame(mine.slice(0, at) + (parseInt(mine[at], 16) ^ 1).toString(16) + mine.slice(at + 1), draw), undefined, `digit ${at}`);
  }
});

test("it is good for one draw, and junk is nothing", () => {
  const proof = comeForward(tickets[0], draw);
  for (const other of [{ chainId: 56 }, { launcher: "0x" + "22".repeat(20) }, { seed: "0x" + "11".repeat(32) }, { keys: [draw.keys[1], ...draw.keys] }]) assert.equal(whoCame(proof, { ...draw, ...other }), undefined);
  for (const junk of ["", "zz", "00", proof + "00", proof.slice(2), "0".repeat(328), "f".repeat(328)]) assert.equal(whoCame(junk, draw), undefined);
});
