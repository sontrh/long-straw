// One whole draw in real time: a copy of BNB Testnet with Flap's real Portal, a live drand beacon, the real
// carrier bot, and players who use the same code as the web page. Takes about two minutes.
import assert from "node:assert/strict";
import { parseEther, parseEventLogs } from "viem";
import { encodeConfig, PORTAL, portalAbi, readClaims, readEntrants, tokenAbi, ZERO } from "../../js/chain.js";
import { publishClaim } from "../../js/nostr.js";
import { makeClaim, strawFor } from "../../js/ticket.js";
import { pause, setStage, USD } from "./stage.mjs";

const PLAYERS = Number(process.env.PLAYERS ?? 12), price = parseEther("500"), seats = 4;
const { client, factory, person, enter, until, log, relay } = await setStage();

const creator = await person("5"), closesAt = Math.floor(Date.now() / 1000) + 25 + 2 * PLAYERS;
const { logs } = await creator.send(PORTAL, portalAbi, "newLauncher", [factory, encodeConfig({
  name: "End to end", symbol: "E2E", meta: "bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq", quoteToken: USD,
  ticketPrice: price, seats: BigInt(seats), closesAt: BigInt(closesAt), claimWindow: 600n, taxBps: 100n, gate: ZERO,
})]);
const [{ args: { launcher, description } }] = parseEventLogs({ abi: portalAbi, eventName: "FlapNewLauncherCreated", logs });
log("draw", launcher, "| Flap shows:", JSON.parse(description).titleEn);

const people = await Promise.all(Array.from({ length: PLAYERS }, () => person("0.01")));
const players = await Promise.all(people.map((each) => enter(each, launcher)));
log(players.length, "players entered,", closesAt - Math.floor(Date.now() / 1000), "s before closing");

let draw = await until(launcher, ["claiming"]);
log("drawn by round", draw.round);
const keys = (await readEntrants(client, draw)).map(({ key }) => key), straws = [];
for (const { ticket, fresh } of players) {
  const claim = makeClaim(ticket, { ...draw, keys }, fresh);
  assert.equal(claim.straw, strawFor(ticket, draw).straw);
  assert.equal(await publishClaim(97, claim, [relay.url]), 1);
  straws.push(claim.straw);
}
const longest = [...straws].sort().slice(-seats), wins = straws.map((straw) => longest.includes(straw));
log("claims handed over");

draw = await until(launcher, ["launched", "calledOff"]);
assert.equal(draw.stage, "launched");
assert.equal(draw.seatsTaken, seats);
let claims;
do {
  await pause(1);
  claims = await readClaims(client, draw);
} while (!claims.every(({ settled }) => settled));

const balance = (token, who) => client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [who] });
for (const [i, { fresh, account }] of players.entries()) {
  assert.equal(await balance(draw.token, fresh), wins[i] ? parseEther("500000000") / BigInt(seats) : 0n);
  assert.equal(await balance(USD, fresh), wins[i] ? 0n : price);
  assert.equal(await client.getBalance({ address: fresh }), parseEther("0.0005"));
  assert.equal(await balance(draw.token, account.address), 0n);
}
assert.equal(claims.length, PLAYERS);
assert.equal(await client.getBalance({ address: launcher }), 0n);
assert.equal(await balance(USD, launcher), 0n);
log(`launched ${draw.token}: ${seats} winners, ${PLAYERS - seats} refunds, nothing left in the contract`);
process.exit(0);
