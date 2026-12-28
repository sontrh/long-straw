// The bot that keeps visitors company on testnet. It opens a draw and is switched off. It comes back with fewer players
// than before, and still has to show every straw and to bring the money home. Takes about three minutes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { encodeConfig, PORTAL, portalAbi, readClaims, readDraw, readEntrants, readLaunchers } from "../../js/chain.js";
import { pause, setStage } from "./stage.mjs";

const PLAYERS = 8;
const { rpc, relay, client, factory, person, until, log, folder } = await setStage(8567);
const purse = await person("1"), keyFile = path.join(folder, "crowd.key");
fs.writeFileSync(keyFile, purse.key, { mode: 0o600 });

let bot;
const start = (...options) => {
  bot = spawn(process.execPath, [new URL("../../bot/crowd.mjs", import.meta.url).pathname, "--rpc", rpc, "--factory", factory, "--relays", relay.url, "--rest", "5", ...options],
    { env: { ...process.env, CROWD_KEY_FILE: keyFile }, stdio: "inherit" });
};
process.on("exit", () => bot.kill());
const patience = async (what, seconds, look) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(1)) {
    const found = await look();
    if (found) return found;
  }
  throw new Error(`waited too long for ${what}`);
};

start("--players", String(PLAYERS), "--open", "80", "--draws", "1");
const launcher = await patience("the players", 60, async () => {
  const [newest] = await readLaunchers(client, factory);
  return newest && (await readDraw(client, newest)).entrantCount === PLAYERS && newest;
});
bot.kill();
start("--players", "3", "--draws", "0");
log("switched off after", PLAYERS, "players had joined, and on again with 3");
// Many others begin in the meantime. Nobody may forget the first one for that.
const busy = await person("1"), config = encodeConfig({ ...(await readDraw(client, launcher)).config, name: "One of many", closesAt: BigInt(Math.floor(Date.now() / 1000) + 86_000), gate: "0x000000000000000000000000000000000000dEaD" });
for (let i = 0; i < 35; i++) await client.waitForTransactionReceipt({ hash: await busy.wallet.writeContract({ address: PORTAL, abi: portalAbi, functionName: "newLauncher", args: [factory, config] }) });
assert.ok(!(await readLaunchers(client, factory)).includes(launcher), "35 newer draws");

const draw = await until(launcher, ["launched", "calledOff"], 200);
assert.equal(draw.stage, "launched");
const entrants = await readEntrants(client, draw), claims = await readClaims(client, draw);
assert.equal(claims.length, PLAYERS, "every straw is on the table");
log("launched, with every straw on the table");

const wallets = [...entrants.map(({ wallet }) => wallet), ...claims.map(({ recipient }) => recipient)], crumbs = 42_000n * await client.getGasPrice();
await patience("the money", 90, async () => (await Promise.all(wallets.map((address) => client.getBalance({ address })))).every((left) => left <= crumbs));
log("the money of all", PLAYERS, "came home");
process.exit(0);
