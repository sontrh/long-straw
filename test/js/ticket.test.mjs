import assert from "node:assert/strict";
import { test } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, hexToBytes, keccak, word } from "../../js/curve.js";
import { verify } from "../../js/proof.js";
import { boxMembers, messageFor, scopeOf } from "../../js/straw.js";
import { makeClaim, randomTicket, strawFor, ticketFromFile, ticketFromSignature, ticketMessage, ticketToFile } from "../../js/ticket.js";

const at = { chainId: 97, launcher: "0x3C8Ca53ee5661D29d3d3C0732689a4b86947EAF0" };
const seed = "0x" + bytesToHex(keccak(word(7)));

test("the same wallet gets the same ticket back, and another draw gives another ticket", async () => {
  const account = privateKeyToAccount("0x" + "11".repeat(32));
  const make = async (draw) => ticketFromSignature(await account.signMessage({ message: ticketMessage(draw) }), draw);
  assert.deepEqual(await make(at), await make(at));
  assert.notEqual((await make(at)).key, (await make({ ...at, launcher: "0x" + "22".repeat(20) })).key);
  assert.notEqual((await make(at)).key, (await make({ ...at, chainId: 56 })).key);
});

test("a ticket survives its file, and other files are refused", () => {
  const ticket = randomTicket(at);
  assert.deepEqual(ticketFromFile(ticketToFile(ticket)), ticket);
  for (const junk of ["{}", '{"chainId":97,"launcher":"0x12","secret":"0x34"}', "hello"]) assert.throws(() => ticketFromFile(junk));
});

test("a claim proves the ticket's own straw, for one recipient only", () => {
  const tickets = Array.from({ length: 9 }, () => randomTicket(at)), keys = tickets.map(({ key }) => key);
  const draw = { ...at, seed, keys }, recipient = "0x" + "ab".repeat(20);
  const claim = makeClaim(tickets[4], draw, recipient);
  assert.equal(claim.straw, strawFor(tickets[4], draw).straw);
  assert.equal(claim.crowd, 9);
  const check = (to) => verify({
    ring: boxMembers(claim.box, 9, hexToBytes(seed.slice(2))).map((i) => hexToBytes(keys[i].slice(2))),
    scope: scopeOf({ ...at, seed: hexToBytes(seed.slice(2)) }), message: messageFor(to), proof: hexToBytes(claim.proof.slice(2)),
  });
  assert.ok(check(recipient));
  assert.ok(!check("0x" + "ac".repeat(20)));
  assert.notEqual(makeClaim(tickets[4], draw, recipient).proof, claim.proof, "proofs are blinded afresh each time");
  assert.throws(() => makeClaim(randomTicket(at), draw, recipient), /not in this draw/);
});
