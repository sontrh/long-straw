// The visitor's wallet, through the interface every browser wallet offers.
import { createWalletClient, custom, numberToHex } from "viem";
import { bscTestnet } from "viem/chains";
import { networks } from "../js/chain.js";
import { $, short } from "./ui.js";

const chain = bscTestnet;
let provider = window.ethereum, account;
const watchers = new Set();
window.addEventListener("eip6963:announceProvider", ({ detail }) => { provider ??= detail.provider; });
window.dispatchEvent(new Event("eip6963:requestProvider"));

export const address = () => account;
export const onWallet = (watcher) => watchers.add(watcher);
const changed = (accounts) => {
  account = accounts[0];
  $("#wallet").textContent = account ? short(account) : "Connect wallet";
  watchers.forEach((watcher) => watcher(account));
};

export async function connectWallet() {
  if (!provider) throw new Error("No wallet found in this browser. The practice round needs none.");
  if (!account) provider.on?.("accountsChanged", changed);
  changed(await provider.request({ method: "eth_requestAccounts" }));
  await comeOver();
  return account;
}

/** Asks the wallet to come over to our network, if it is on another. */
async function comeOver() {
  const chainId = numberToHex(chain.id);
  if (await provider.request({ method: "eth_chainId" }) === chainId) return;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    if (error.code === 4001) throw error;
    await provider.request({ method: "wallet_addEthereumChain", params: [{
      chainId, chainName: networks[chain.id].name, nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
      rpcUrls: [networks[chain.id].rpc[0]], blockExplorerUrls: [networks[chain.id].explorer],
    }] });
  }
}

/** Without this, a wallet that is out of gas says so in words that nobody understands. */
async function canPay(chain, value = 0n, gas = 0n) {
  const [has, price] = await Promise.all([chain.getBalance({ address: account }), chain.getGasPrice()]);
  if (has <= value + gas * price) throw new Error("This wallet has too little test BNB for that. Get some at www.bnbchain.org/en/testnet-faucet");
}

const client = () => createWalletClient({ account, chain, transport: custom(provider) });
export const signMessage = (message) => client().signMessage({ message });
/** Send a call if a dry run says it works. The chain moves on in between, so it takes some more gas along. */
export async function write(chain, call) {
  const what = { account, ...call };
  await comeOver();
  await canPay(chain, call.value);
  const { request } = await chain.simulateContract(what), gas = (await chain.estimateContractGas(what) * 13n) / 10n;
  await canPay(chain, call.value, gas);
  return client().writeContract({ ...request, gas });
}
