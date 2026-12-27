// Reading and calling the contracts, for the site and for the bot.
import { createPublicClient, encodeAbiParameters, fallback, http, parseAbi } from "viem";
import { bscTestnet } from "viem/chains";
import { hexToBytes, concatBytes, keccak, bytesToHex } from "./curve.js";
import networks from "./networks.json" with { type: "json" };

export { networks };
export const ZERO = "0x0000000000000000000000000000000000000000";
export const PORTAL = "0x000042108465206185A077Edc3F3fd2b49060000";
const TOKEN_IMPLEMENTATION = "0x7777c57ff7dc441c1715b2e36fa581c48B782222";
export const STAGES = ["open", "drawing", "claiming", "ready", "launched", "calledOff"];

const CONFIG = "(string name, string symbol, string meta, address quoteToken, uint256 ticketPrice, uint256 seats, uint256 closesAt, uint256 claimWindow, uint256 taxBps, address gate)";

export const strawAbi = parseAbi([
  `function config() view returns (${CONFIG})`,
  "function stage() view returns (uint8)",
  "function creator() view returns (address)",
  "function round() view returns (uint64)",
  "function seed() view returns (bytes32)",
  "function claimsEnd() view returns (uint256)",
  "function seatsTaken() view returns (uint256)",
  "function token() view returns (address)",
  "function pool() view returns (address)",
  "function tip() view returns (uint256)",
  "function gasMoney() view returns (uint256)",
  "function entered(address) view returns (bool)",
  "function shown(bytes32) view returns (bool)",
  "function boxes() view returns (uint256)",
  "function boxKeys(uint256) view returns (bytes)",
  "function entrantCount() view returns (uint256)",
  "function claimCount() view returns (uint256)",
  "function entrants(uint256, uint256) view returns ((bytes32[3] key, address wallet, bool settled)[])",
  "function claims(uint256, uint256) view returns ((bytes32 straw, address recipient, uint40 time, bool seat, bool settled)[])",
  "function enter(bytes key) payable",
  "function draw(bytes signature)",
  "function deal(uint256 box) returns (address)",
  "function claim(uint256 box, address recipient, bytes proof)",
  "function launch(bytes32 salt)",
  "function settle(uint256 from, uint256 to)",
  "error BadConfig()", "error WrongStage()", "error OneTicketPerWallet()", "error NotAllowed()", "error BadKey()",
  "error WrongPayment()", "error WrongBeacon()", "error AlreadyClaimed()", "error UseANewWallet()", "error BadBox()",
  "error BadProof()", "error BadCrowd()", "error PrecompileFailed()",
  "error LaunchLiquidityTooLow(uint256 poolUsd, uint256 neededUsd)", "error CreationPaused()",
]);

export const factoryAbi = parseAbi([
  "function count() view returns (uint256)",
  "function launchers(uint256, uint256) view returns (address[])",
  "function implementation() view returns (address)",
]);

export const portalAbi = parseAbi([
  "function newLauncher(address factory, bytes data) payable returns (address launcher)",
  "function launchQuoteConfig(uint8 kind, address quote) view returns (bool enabled, uint256 usd)",
  "event FlapNewLauncherCreated(address launcher, address launcherFactory, address creator, string description)",
  "error BadConfig()", "error LauncherFactoryNotEnabled(address factory)",
]);

export const tokenAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address, address) view returns (uint256)",
  "function approve(address, uint256) returns (bool)",
  "function mint(address, uint256)",
]);

export function connect(chainId = 97, url) {
  const network = networks[chainId];
  const transport = url ? http(url) : fallback(network.rpc.map((each) => http(each, { timeout: 12_000 })));
  return createPublicClient({ chain: bscTestnet, transport, batch: { multicall: true }, pollingInterval: 1_000 });
}

/** Everything about a draw that fits on a card. */
export async function readDraw(client, launcher, chainId = 97) {
  const read = (functionName, args = []) => client.readContract({ address: launcher, abi: strawAbi, functionName, args });
  const [config, stage, creator, round, seed, claimsEnd, seatsTaken, token, pool, entrants, claims, tip, gasMoney] = await Promise.all(
    ["config", "stage", "creator", "round", "seed", "claimsEnd", "seatsTaken", "token", "pool", "entrantCount", "claimCount", "tip", "gasMoney"].map((name) => read(name)),
  );
  return {
    chainId, launcher, config, stage: STAGES[stage], creator, round: Number(round), seed, claimsEnd: Number(claimsEnd),
    seatsTaken: Number(seatsTaken), seats: Number(config.seats), closesAt: Number(config.closesAt), token, pool,
    entrantCount: Number(entrants), claimCount: Number(claims), tip, gasMoney,
  };
}

const inPages = async (count, size, read) => {
  const pages = [];
  for (let from = 0; from < count; from += size) pages.push(read(BigInt(from), BigInt(Math.min(from + size, count))));
  return (await Promise.all(pages)).flat();
};

/** Every entry, in order: {key, wallet, settled}. */
export const readEntrants = (client, draw) =>
  inPages(draw.entrantCount, 200, (from, to) =>
    client.readContract({ address: draw.launcher, abi: strawAbi, functionName: "entrants", args: [from, to] }))
    .then((list) => list.map(({ key, wallet, settled }) => ({ key: "0x" + key.map((part) => part.slice(2)).join(""), wallet, settled })));

/** Every claim, in order: {straw, recipient, time, seat, settled}. */
export const readClaims = (client, draw) =>
  inPages(draw.claimCount, 400, (from, to) =>
    client.readContract({ address: draw.launcher, abi: strawAbi, functionName: "claims", args: [from, to] }));

export async function readLaunchers(client, factory, newest = 30) {
  const count = await client.readContract({ address: factory, abi: factoryAbi, functionName: "count" });
  const from = count > BigInt(newest) ? count - BigInt(newest) : 0n;
  const list = await client.readContract({ address: factory, abi: factoryAbi, functionName: "launchers", args: [from, count] });
  return [...list].reverse();
}

export const encodeConfig = (config) =>
  encodeAbiParameters([{ type: "tuple", components: strawAbi[0].outputs[0].components }], [config]);

/** A salt that gives the token an address ending in 7777, as Flap asks. About 65,000 tries, half a second. */
export function mineSalt(launcher, portal = PORTAL) {
  const code = concatBytes(
    hexToBytes("3d602d80600a3d3981f3363d3d373d3d3d363d73"), hexToBytes(TOKEN_IMPLEMENTATION.slice(2)),
    hexToBytes("5af43d82803e903d91602b57fd5bf3"),
  );
  const input = concatBytes(new Uint8Array([0xff]), hexToBytes(portal.slice(2)), keccak(hexToBytes(launcher.slice(2))), keccak(code));
  const counter = new DataView(input.buffer, 21 + 24, 8);
  for (let i = 0n; ; i++) {
    counter.setBigUint64(0, i);
    const hash = keccak(input);
    if (hash[30] === 0x77 && hash[31] === 0x77) return "0x" + bytesToHex(input.subarray(21, 53));
  }
}

