#!/usr/bin/env node
// Company for whoever tries the testnet site: keeps one draw open, and joins every draw with a handful of players of
// its own, so that nobody has to find seven friends first. They play by the same rules, with play money. On a real
// network this would be a fake crowd, so it refuses to run on one.
//
//   CROWD_KEY_FILE=~/crowd.key node bot/crowd.mjs [--players 12] [--open 10800] [--draws N] [--guests 12] [--rpc URL] [--factory 0x...]
//
// --open is how long its own draws take entries, in seconds; --draws, how many it opens before it stops, if ever;
// --guests, how many draws of others it joins in a day.
import fs from "node:fs";
import { parseArgs } from "node:util";
import { createWalletClient, encodeFunctionData, formatEther, http, parseAbi, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { connect, encodeConfig, factoryAbi, networks, PORTAL, portalAbi, readClaims, readDraw, readEntrants, readLaunchers, strawAbi, tokenAbi, ZERO } from "../js/chain.js";
import { bytesToHex, concatBytes, hexToBytes, keccak, utf8ToBytes, word } from "../js/curve.js";
import { publishClaim, RELAYS } from "../js/nostr.js";
import { makeClaim, strawFor, ticketFromSignature, ticketMessage } from "../js/ticket.js";

const { values: options } = parseArgs({
  options: {
    players: { type: "string", default: "12" }, open: { type: "string", default: "10800" }, guests: { type: "string", default: "12" },
    rest: { type: "string", default: "600" }, draws: { type: "string", default: "Infinity" }, rpc: { type: "string" }, factory: { type: "string" }, relays: { type: "string" },
  },
});
const CHAIN = 97, USD = "0x190C989D5665a0e404B444b53CAE9AbCfb600157", MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";
const network = networks[CHAIN], factory = options.factory ?? network.factory, relays = options.relays?.split(",") ?? RELAYS;
const key = fs.readFileSync(process.env.CROWD_KEY_FILE, "utf8").trim(), account = privateKeyToAccount(key);
const client = connect(CHAIN, options.rpc), transport = http(options.rpc ?? network.rpc[0], { timeout: 30_000 });
const walletOf = (account) => createWalletClient({ account, chain: bscTestnet, transport });
const purse = walletOf(account), PLAYERS = Number(options.players);
const log = (...words) => console.log(new Date().toISOString().slice(0, 19), ...words);
const now = () => Date.now() / 1000, pause = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const erc20 = parseAbi(["function mint(address, uint256)"]);
const multicall = parseAbi(["function aggregate3Value((address target, bool allowFailure, uint256 value, bytes callData)[] calls) payable returns ((bool, bytes)[])"]);

/** A player's keys come from ours and the draw's address, so a restart finds them again. */
const derive = (launcher, i, what) => privateKeyToAccount("0x" + bytesToHex(keccak(concatBytes(
  hexToBytes(key.slice(2)), hexToBytes(launcher.slice(2)), word(i), utf8ToBytes(what)))));
/** Which of our players are in a draw. There can be more of them than --players says today. */
function ours(launcher, entrants) {
  const wallets = new Set(entrants.map(({ wallet }) => wallet));
  return Array.from({ length: Math.max(PLAYERS, 50) }, (_, i) => i).filter((i) => wallets.has(derive(launcher, i, "player").address));
}
const done = async (hash) => {
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (receipt.status !== "success") throw new Error(`failed: ${hash}`);
  return receipt;
};

async function open() {
  const count = Number(await client.readContract({ address: factory, abi: factoryAbi, functionName: "count" }));
  const config = {
    name: `Practice Straw ${count + 1}`, symbol: `STRAW${count + 1}`, meta: network.meta ?? "", quoteToken: USD, ticketPrice: parseEther("500"), seats: 6n,
    closesAt: BigInt(Math.floor(now()) + Number(options.open)), claimWindow: 600n, taxBps: 100n, gate: ZERO,
  };
  await done(await purse.writeContract({ address: PORTAL, abi: portalAbi, functionName: "newLauncher", args: [factory, encodeConfig(config)] }));
  log("opened", config.symbol);
}

const guests = new Map(); // draws of others that we joined, and when
async function join(draw) {
  const { launcher, config, tip, gasMoney } = draw, native = config.quoteToken === ZERO;
  if (config.gate !== ZERO || (config.quoteToken !== USD && !(native && config.ticketPrice <= parseEther("0.002")))) return;
  const present = new Set((await readEntrants(client, draw)).map(({ wallet }) => wallet));
  const players = Array.from({ length: PLAYERS }, (_, i) => derive(launcher, i, "player")).filter(({ address }) => !present.has(address));
  if (!players.length) return;
  if (draw.creator !== account.address && !guests.has(launcher)) {
    for (const [other, time] of guests) if (now() - time > 86_400) guests.delete(other);
    if (guests.size >= Number(options.guests)) return;
    guests.set(launcher, now());
  }
  const deposit = tip + gasMoney + (native ? config.ticketPrice : 0n), gas = 500_000n * await client.getGasPrice();
  // One transaction gives everybody what they need.
  const calls = players.flatMap(({ address }) => [
    { target: address, allowFailure: false, value: deposit + gas, callData: "0x" },
    ...(native ? [] : [{ target: USD, allowFailure: false, value: 0n, callData: encodeFunctionData({ abi: erc20, functionName: "mint", args: [address, config.ticketPrice] }) }]),
  ]);
  await done(await purse.writeContract({ address: MULTICALL, abi: multicall, functionName: "aggregate3Value", args: [calls], value: (deposit + gas) * BigInt(players.length) }));
  const results = await Promise.allSettled(players.map(async (player, i) => {
    await pause(i / 2); // public nodes do not like a burst
    const at = { chainId: CHAIN, launcher }, wallet = walletOf(player);
    const ticket = ticketFromSignature(await player.signMessage({ message: ticketMessage(at) }), at);
    if (!native) await done(await wallet.writeContract({ address: USD, abi: tokenAbi, functionName: "approve", args: [launcher, config.ticketPrice] }));
    await done(await wallet.writeContract({ address: launcher, abi: strawAbi, functionName: "enter", args: [ticket.key], value: deposit }));
  }));
  const failed = results.filter(({ status }) => status === "rejected").map(({ reason }) => reason.shortMessage ?? reason.message);
  log(config.symbol, players.length - failed.length, "of us joined", ...(failed.length ? ["and", failed.length, "could not:", failed[0]] : []));
}

const handed = new Map(); // straw => when its claim was last handed to the relays
const allShown = new Set(); // draws where every straw of ours is on the table, or where we were not
async function show(draw) {
  if (allShown.has(draw.launcher)) return;
  const entrants = await readEntrants(client, draw), keys = entrants.map(({ key }) => key);
  const shown = new Set((await readClaims(client, draw)).map(({ straw }) => straw));
  let missing = 0, given = 0;
  for (const i of ours(draw.launcher, entrants)) {
    const player = derive(draw.launcher, i, "player"), at = { chainId: CHAIN, launcher: draw.launcher };
    const ticket = ticketFromSignature(await player.signMessage({ message: ticketMessage(at) }), at), { straw } = strawFor(ticket, draw);
    if (shown.has(straw)) continue;
    missing++;
    if (now() - (handed.get(straw) ?? 0) < 300) continue;
    const taken = await publishClaim(CHAIN, makeClaim(ticket, { ...draw, keys }, derive(draw.launcher, i, "new wallet").address), relays);
    if (taken) {
      handed.set(straw, now());
      given++;
    }
    await pause(1 + Math.random() * 8); // people do not all come at once
  }
  if (!missing) allShown.add(draw.launcher);
  if (given) log(draw.config.symbol, given, "of our straws are on the relays");
}

const over = new Map(); // finished draws, and when we first saw them so. Infinity: our money is out.
/** What is left in our players' wallets comes home, some minutes after a draw is over. Play money, and ours. */
async function sweep(draw) {
  if (!over.has(draw.launcher)) over.set(draw.launcher, now() + Number(options.rest));
  if (now() < over.get(draw.launcher)) return;
  const gasPrice = await client.getGasPrice(), fee = gasPrice * 21_000n;
  const players = new Set([...Array(PLAYERS).keys(), ...ours(draw.launcher, await readEntrants(client, draw))]); // the first are there for those who got money and could not join
  const wallets = [...players].flatMap((i) => ["player", "new wallet"].map((what) => derive(draw.launcher, i, what)));
  const balances = await Promise.all(wallets.map(({ address }) => client.getBalance({ address })));
  let sum = 0n;
  for (const [i, from] of wallets.entries()) {
    if (balances[i] < 2n * fee) continue;
    await done(await walletOf(from).sendTransaction({ to: account.address, value: balances[i] - fee, gas: 21_000n, gasPrice, type: "legacy" }));
    sum += balances[i] - fee;
  }
  over.set(draw.launcher, Infinity);
  if (sum) log(draw.config.symbol, formatEther(sum), "BNB came back");
}

if (!factory) throw new Error("no factory: pass --factory");
log("crowd", account.address);
let opened = 0, left = Number(options.draws);
for (;;) {
  try {
    const launchers = await readLaunchers(client, factory, Infinity), draws = [];
    for (const launcher of launchers) if (over.get(launcher) !== Infinity || !allShown.has(launcher)) draws.push(await readDraw(client, launcher));
    // Ours has to be among the newest, or nobody finds it on the page. The minute is for nodes that are a little behind.
    const seen = new Set(launchers.slice(0, 20));
    if (left > 0 && !draws.some(({ launcher, stage, creator }) => seen.has(launcher) && stage === "open" && creator === account.address) && now() - opened > 60) {
      await open();
      opened = now();
      left--;
    }
    for (const draw of draws) if (draw.stage === "open" && draw.closesAt - now() > 45) await join(draw);
    for (const draw of draws) if (["launched", "calledOff"].includes(draw.stage)) await sweep(draw);
    for (const draw of draws) if (["claiming", "ready", "launched", "calledOff"].includes(draw.stage)) {
      if (BigInt(draw.seed) && draw.claimCount < draw.entrantCount) await show(draw);
      else if (["launched", "calledOff"].includes(draw.stage)) allShown.add(draw.launcher);
    }
  } catch (error) {
    log("trouble:", error.shortMessage ?? error.message);
  }
  await pause(15);
}
