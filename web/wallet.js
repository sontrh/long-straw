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
  changed(await provider.request({ method: "eth_requestAccounts" }));
  provider.on?.("accountsChanged", changed);
  const chainId = numberToHex(chain.id);
  if (await provider.request({ method: "eth_chainId" }) !== chainId) {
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
  return account;
}

const client = () => createWalletClient({ account, chain, transport: custom(provider) });
export const signMessage = (message) => client().signMessage({ message });
/** Send a call if a dry run says it works. The chain moves on in between, so it takes some more gas along. */
export async function write(chain, call) {
  const what = { account, ...call }, { request } = await chain.simulateContract(what);
  return client().writeContract({ ...request, gas: (await chain.estimateContractGas(what) * 13n) / 10n });
}
