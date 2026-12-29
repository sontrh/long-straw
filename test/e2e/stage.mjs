// What the end-to-end tests share: a copy of BNB Testnet, with Flap's real Portal on it, our factory, a relay, the
// real carrier bot, and people with money. Needs forge's output in out/ and anvil.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWalletClient, http, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { connect, PORTAL, readDraw, strawAbi, tokenAbi } from "../../js/chain.js";
import { ticketFromSignature, ticketMessage } from "../../js/ticket.js";
import { startRelay } from "./relay.mjs";

export const USD = "0x190C989D5665a0e404B444b53CAE9AbCfb600157"; // Flap's test dollar: anybody can mint it
const FORK = process.env.BSC_TESTNET_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com";
export const pause = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

export async function setStage(port = 8547) {
  const rpc = `http://127.0.0.1:${port}`, relay = startRelay(port + 1), children = [], began = Date.now();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "long-straw-"));
  const run = (command, args, env) => children.push(spawn(command, args, { env: { ...process.env, ...env }, stdio: "inherit" }));
  const stop = () => {
    children.forEach((child) => child.kill());
    relay.close();
    fs.rmSync(folder, { recursive: true, force: true });
  };
  process.on("exit", stop);

  run("anvil", ["--fork-url", FORK, "--fork-block-number=-5", "--port", String(port), "--chain-id", "97", "--hardfork", "prague", "--block-time", "1", "--silent"]);
  const client = connect(97, rpc);
  // Until the copy has made a block of its own, it asks the public node for the newest one, and that node may not have it yet.
  for (let tries = 0, first; ; tries++) {
    try {
      const now = await client.getBlockNumber({ cacheTime: 0 });
      if (now > (first ??= now)) break;
      if (tries > 60) throw new Error("the copy of the chain makes no blocks");
    } catch (error) { if (tries > 60) throw error; }
    await pause(0.5);
  }
  // The copy fetches what it needs from the real chain, one slot at a time. Fetch the token once, before the crowd comes.
  await client.readContract({ address: USD, abi: tokenAbi, functionName: "balanceOf", args: [PORTAL] });

  const log = (...words) => console.log(`${((Date.now() - began) / 1000).toFixed(0).padStart(4)}s`, ...words);
  const mined = async (hash) => {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 60_000 });
    assert.equal(receipt.status, "success");
    return receipt;
  };
  const person = async (bnb) => {
    const key = generatePrivateKey(), account = privateKeyToAccount(key);
    await client.request({ method: "anvil_setBalance", params: [account.address, "0x" + parseEther(bnb).toString(16)] });
    const wallet = createWalletClient({ account, chain: bscTestnet, transport: http(rpc, { timeout: 60_000 }) });
    const send = async (address, abi, functionName, args, value) => mined(await wallet.writeContract({ address, abi, functionName, args, value }));
    return { key, account, wallet, send };
  };

  const deployer = await person("5"), carrier = await person("5"), keyFile = path.join(folder, "carrier.key");
  const { abi, bytecode } = JSON.parse(fs.readFileSync(new URL("../../out/StrawFactory.sol/StrawFactory.json", import.meta.url)));
  const { contractAddress: factory } = await mined(await deployer.wallet.deployContract({
    abi, bytecode: bytecode.object, args: [PORTAL, parseEther("0.0003"), parseEther("0.0005")],
  }));
  fs.writeFileSync(keyFile, carrier.key, { mode: 0o600 });
  run(process.execPath, [new URL("../../bot/carrier.mjs", import.meta.url).pathname, "--rpc", rpc, "--factory", factory, "--relays", relay.url, "--every", "2", "--batch", "4"],
    { CARRIER_KEY_FILE: keyFile });
  log("factory", factory);

  /** Somebody enters, with a ticket made the way the page makes it. */
  const enter = async (player, launcher) => {
    const at = { chainId: 97, launcher }, { config, tip, gasMoney } = await readDraw(client, launcher);
    const ticket = ticketFromSignature(await player.account.signMessage({ message: ticketMessage(at) }), at);
    await player.send(USD, tokenAbi, "mint", [player.account.address, config.ticketPrice]);
    await player.send(USD, tokenAbi, "approve", [launcher, config.ticketPrice]);
    await player.send(launcher, strawAbi, "enter", [ticket.key], tip + gasMoney);
    return { ...player, ticket, fresh: privateKeyToAccount(generatePrivateKey()).address };
  };
  const until = async (launcher, stages, seconds = 150) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(1)) {
      const draw = await readDraw(client, launcher);
      if (stages.includes(draw.stage)) return draw;
    }
    throw new Error(`waited too long for ${stages}`);
  };
  return { rpc, relay, client, factory, person, enter, until, mined, log, folder, stop };
}
