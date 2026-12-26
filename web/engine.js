// The practice round: the contracts of src/, the very same bytecode, run by an EVM inside the page.
// Only Flap's Portal is a stand-in (test/support/MockPortal.sol), because the real one lives on a chain.
import { Common, Hardfork, Mainnet } from "@ethereumjs/common";
import { createEVM } from "@ethereumjs/evm";
import { createAccount, createAddressFromString, createBlock, hexToBytes } from "./ethereumjs.js";
import { bytesToHex, decodeErrorResult, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, parseEther } from "viem";
import { encodeConfig, portalAbi, strawAbi, tokenAbi, ZERO } from "../js/chain.js";

export const CHAIN = 97;
const STAGES = ["open", "drawing", "claiming", "ready", "launched", "calledOff"];
const TIP = parseEther("0.0002"), GAS_MONEY = parseEther("0.0003");

export class PracticeChain {
  /** @param contracts the creation code of the factory and of the stand-in Portal, as hex */
  static async start(contracts, time) {
    const chain = new PracticeChain();
    const common = new Common({ chain: { ...Mainnet, chainId: CHAIN }, hardfork: Hardfork.Prague });
    chain.evm = await createEVM({ common, allowUnlimitedContractSize: false });
    chain.time = time;
    chain.creator = "0x" + "c0de".repeat(10);
    await chain.fund(chain.creator, parseEther("10"));
    const deploy = async (data) => (await chain.run({ data })).created;
    chain.portal = await deploy(contracts.portal);
    const settings = encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "uint256" }], [chain.portal, TIP, GAS_MONEY]);
    chain.factory = await deploy(contracts.factory + settings.slice(2));
    return chain;
  }

  async fund(address, amount) {
    await this.evm.stateManager.putAccount(createAddressFromString(address), createAccount({ balance: amount, nonce: 0n }));
  }

  async run({ from = this.creator, to, data, value = 0n }) {
    const result = await this.evm.runCall({
      caller: createAddressFromString(from), to: to && createAddressFromString(to), data: hexToBytes(data), value,
      gasLimit: 30_000_000n, block: createBlock(this.time),
    });
    const { exceptionError, returnValue, executionGasUsed } = result.execResult;
    if (exceptionError) throw Object.assign(new Error(exceptionError.error), { data: bytesToHex(returnValue) });
    return { data: bytesToHex(returnValue), gas: executionGasUsed, created: result.createdAddress?.toString() };
  }

  /** Call a contract. A refusal throws an error whose message is the contract's own word for it. */
  async call(address, abi, functionName, args = [], { from, value } = {}) {
    try {
      const { data, gas } = await this.run({ from, to: address, value, data: encodeFunctionData({ abi, functionName, args }) });
      return { result: decodeFunctionResult({ abi, functionName, data }), gas };
    } catch (error) {
      if (!error.data || error.data === "0x") throw error;
      throw new Error(decodeErrorResult({ abi, data: error.data }).errorName);
    }
  }

  async read(address, functionName, args) {
    return (await this.call(address, strawAbi, functionName, args)).result;
  }

  async createDraw({ price, seats, closesAt }) {
    const config = {
      name: "Practice", symbol: "PRACTICE", meta: "", quoteToken: ZERO, ticketPrice: price, seats: BigInt(seats),
      closesAt: BigInt(closesAt), claimWindow: 600n, taxBps: 100n, gate: ZERO,
    };
    const { result } = await this.call(this.portal, portalAbi, "newLauncher", [this.factory, encodeConfig(config)]);
    this.launcher = result;
    this.price = price;
    return result;
  }

  async enter(wallet, key) {
    const value = this.price + TIP + GAS_MONEY;
    await this.fund(wallet, value);
    return this.call(this.launcher, strawAbi, "enter", [key], { from: wallet, value });
  }

  stage = async () => STAGES[await this.read(this.launcher, "stage")];
  balance = async (token, wallet) => (await this.call(token, tokenAbi, "balanceOf", [wallet])).result;
  native = async (wallet) => (await this.evm.stateManager.getAccount(createAddressFromString(wallet)))?.balance ?? 0n;
}

