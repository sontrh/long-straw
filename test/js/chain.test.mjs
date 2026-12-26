import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeAbiParameters, getContractAddress } from "viem";
import { encodeConfig, mineSalt, PORTAL, strawAbi, ZERO } from "../../js/chain.js";

test("the salt gives the token an address ending in 7777", () => {
  const launcher = "0x3C8Ca53ee5661D29d3d3C0732689a4b86947EAF0", salt = mineSalt(launcher);
  const bytecode = "0x3d602d80600a3d3981f3363d3d373d3d3d363d737777c57ff7dc441c1715b2e36fa581c48B7822225af43d82803e903d91602b57fd5bf3";
  assert.match(getContractAddress({ opcode: "CREATE2", from: PORTAL, salt, bytecode }), /7777$/);
  assert.notEqual(mineSalt("0x" + "11".repeat(20)), salt, "draws do not get in each other's way");
});

test("the terms are packed the way the contract reads them", () => {
  const config = {
    name: "A", symbol: "B", meta: "c", quoteToken: ZERO, ticketPrice: 1n, seats: 2n, closesAt: 3n, claimWindow: 4n, taxBps: 5n, gate: ZERO,
  };
  assert.deepEqual(decodeAbiParameters([{ type: "tuple", components: strawAbi[0].outputs[0].components }], encodeConfig(config))[0], config);
});
