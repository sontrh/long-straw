#!/usr/bin/env node
// Puts the factory on a chain and writes its address into js/networks.json. Run `forge build` first.
//
//   DEPLOYER_KEY_FILE=~/deployer.key node bot/deploy.mjs [--chain 97] [--tip 0.0002] [--gas-money 0.0002] [--rpc URL]
import fs from "node:fs";
import { parseArgs } from "node:util";
import { createWalletClient, formatEther, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { connect, factoryAbi, networks, PORTAL } from "../js/chain.js";

const { values: options } = parseArgs({
  options: {
    chain: { type: "string", default: "97" }, tip: { type: "string", default: "0.0002" }, "gas-money": { type: "string", default: "0.0002" }, rpc: { type: "string" },
  },
});
const network = networks[options.chain], client = connect(Number(options.chain), options.rpc);
const account = privateKeyToAccount(fs.readFileSync(process.env.DEPLOYER_KEY_FILE, "utf8").trim());
const wallet = createWalletClient({ account, chain: bscTestnet, transport: http(options.rpc ?? network.rpc[0]) });
const { abi, bytecode } = JSON.parse(fs.readFileSync(new URL("../out/StrawFactory.sol/StrawFactory.json", import.meta.url)));

console.log("deploying from", account.address, "with", formatEther(await client.getBalance(account)), "BNB");
const hash = await wallet.deployContract({ abi, bytecode: bytecode.object, args: [PORTAL, parseEther(options.tip), parseEther(options["gas-money"])] });
const { status, contractAddress, gasUsed } = await client.waitForTransactionReceipt({ hash });
if (status !== "success") throw new Error(`the deployment failed: ${hash}`);
console.log("factory", contractAddress, `(${gasUsed} gas, ${hash})`);
console.log("launcher", await client.readContract({ address: contractAddress, abi: factoryAbi, functionName: "implementation" }));

const file = new URL("../js/networks.json", import.meta.url), all = JSON.parse(fs.readFileSync(file, "utf8"));
all[options.chain].factory = contractAddress;
fs.writeFileSync(file, JSON.stringify(all, null, 2) + "\n");
