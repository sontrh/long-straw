#!/usr/bin/env node
// Keeps draws moving. None of this needs permission, so anyone can run one, and one honest carrier is enough:
// it brings the beacon, carries claims from the public relays for their tips, launches the token, and pays out.
//
// It gathers claims for a while and carries them in a shuffled batch, so that the order says nothing.
//
//   CARRIER_KEY_FILE=~/carrier.key node bot/carrier.mjs [--batch 60] [--once] [--chain 97] [--rpc URL] [--factory 0x...]
import { randomInt } from "node:crypto";
import fs from "node:fs";
import { parseArgs } from "node:util";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { bytesToHex, hexToBytes } from "../js/curve.js";
import { connect, mineSalt, networks, readClaims, readDraw, readLaunchers, strawAbi } from "../js/chain.js";
import { fetchRound, timeOf, uncompress } from "../js/drand.js";
import { fetchClaims, RELAYS } from "../js/nostr.js";
import { strawOf } from "../js/straw.js";

const { values: options } = parseArgs({
  options: {
    once: { type: "boolean" }, chain: { type: "string", default: "97" }, rpc: { type: "string" },
    factory: { type: "string" }, relays: { type: "string" }, every: { type: "string", default: "6" },
    batch: { type: "string", default: "60" },
  },
});
const chainId = Number(options.chain), network = networks[chainId];
const factory = options.factory ?? network.factory, relays = options.relays?.split(",") ?? RELAYS;
const account = privateKeyToAccount(fs.readFileSync(process.env.CARRIER_KEY_FILE, "utf8").trim());
const client = connect(chainId, options.rpc);
const wallet = createWalletClient({ account, chain: bscTestnet, transport: http(options.rpc ?? network.rpc[0]) });
const log = (...words) => console.log(new Date().toISOString().slice(0, 19), ...words);
const finished = new Set(); // draws with nothing left to do
const waits = new Map(); // draws that are over, but for people who never came: {until, claims}
const carried = new Map(); // when each draw had its last batch
const refused = new Map(); // when Flap last turned a launch down. It may be too small, and then it never works

/** Send a call if a dry run says it works. Resolves to true once it is in a block. */
async function send(draw, functionName, args) {
  const name = `${draw.config.symbol} ${draw.launcher.slice(0, 8)}`;
  try {
    const { request } = await client.simulateContract({ account, address: draw.launcher, abi: strawAbi, functionName, args });
    const gas = await client.estimateContractGas({ account, address: draw.launcher, abi: strawAbi, functionName, args });
    const hash = await wallet.writeContract({ ...request, gas: (gas * 12n) / 10n });
    const { status, gasUsed } = await client.waitForTransactionReceipt({ hash });
    log(name, functionName, status, `${gasUsed} gas`, hash);
    return status === "success";
  } catch (error) {
    log(name, functionName, "not now:", error.shortMessage ?? error.message);
    return false;
  }
}

async function carryClaims(draw, claims) {
  const waiting = claims.filter((claim) => claim.launcher === draw.launcher.toLowerCase());
  const now = Date.now() / 1000, last = carried.get(draw.launcher) ?? carried.set(draw.launcher, now).get(draw.launcher);
  const hurry = draw.stage === "claiming" && draw.claimsEnd - now < 120;
  if (!options.once && !hurry && now - last < Number(options.batch)) return;
  carried.set(draw.launcher, now);
  shuffle(waiting);
  for (const claim of waiting) {
    const straw = "0x" + bytesToHex(strawOf(hexToBytes(claim.proof.slice(2))));
    const known = await client.readContract({ address: draw.launcher, abi: strawAbi, functionName: "shown", args: [straw] });
    if (!known) await send(draw, "claim", [BigInt(claim.box), claim.recipient, claim.proof]);
  }
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
}

/** Pay out whatever is left, in runs of neighbours so that nothing already paid is walked over twice. */
async function settle(draw, list, owed) {
  let from = -1;
  for (let i = 0; i <= list.length; i++) {
    const open = i < list.length && owed(list[i]);
    if (open && from < 0) from = i;
    if (from >= 0 && (!open || i - from === 100)) {
      await send(draw, "settle", [BigInt(from), BigInt(i)]);
      from = open ? i : -1;
    }
  }
}

async function tend(launcher, claims) {
  const draw = await readDraw(client, launcher, chainId), now = Date.now() / 1000;
  if (draw.stage === "drawing" && now > timeOf(draw.round) + 1) {
    const { signature } = await fetchRound(draw.round);
    if (await send(draw, "draw", ["0x" + bytesToHex(uncompress(signature))])) return tend(launcher, claims);
  }
  const drawn = BigInt(draw.seed) !== 0n;
  if (drawn && draw.claimCount < draw.entrantCount) await carryClaims(draw, claims);
  const after = await readDraw(client, launcher, chainId);
  if (after.stage === "ready" && now - (refused.get(launcher) ?? 0) > 600) {
    if (await send(after, "launch", [mineSalt(launcher)])) return tend(launcher, claims);
    refused.set(launcher, now);
  }
  if (after.stage === "launched" || after.stage === "calledOff") {
    if (drawn) await settle(after, await readClaims(client, after), (claim) => !claim.settled);
    else {
      const entrants = await client.readContract({
        address: launcher, abi: strawAbi, functionName: "entrants", args: [0n, BigInt(after.entrantCount)],
      });
      await settle(after, entrants, (entrant) => !entrant.settled);
    }
    if (!drawn || after.claimCount === after.entrantCount) finished.add(launcher);
    else waits.set(launcher, { until: now + 600, claims: claims.filter((claim) => claim.launcher === launcher.toLowerCase()).length });
  }
}

async function round() {
  // All of them: a draw that takes entries for days must not be forgotten because many others began after it.
  const launchers = (await readLaunchers(client, factory, Infinity)).filter((launcher) => !finished.has(launcher));
  if (!launchers.length) return;
  const claims = await fetchClaims(chainId, undefined, relays);
  for (const launcher of launchers) {
    const rest = waits.get(launcher);
    if (rest && Date.now() / 1000 < rest.until && claims.filter((claim) => claim.launcher === launcher.toLowerCase()).length === rest.claims) continue;
    try {
      await tend(launcher, claims);
    } catch (error) {
      log(launcher, "trouble:", error.shortMessage ?? error.message);
    }
  }
}

if (!factory) throw new Error("no factory: pass --factory");
log("carrier", account.address, "on", network.name);
do {
  try {
    await round();
  } catch (error) {
    log("trouble:", error.shortMessage ?? error.message);
  }
  if (!options.once) await new Promise((resolve) => setTimeout(resolve, Number(options.every) * 1000));
} while (!options.once);
