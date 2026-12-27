// The visitor's wallet, through the interface every browser wallet offers.
import { createWalletClient, custom, numberToHex } from "viem";
import { bscTestnet } from "viem/chains";
import { networks } from "../js/chain.js";
import { $, short } from "./ui.js";

const chain = bscTestnet;
let provider, account, shown = "";
const watchers = new Set();

export const address = () => account;
export const onWallet = (watcher) => watchers.add(watcher);
/** The accounts that the wallet shows us, the one in use first. It says the same more than once. */
function changed(accounts) {
  if (accounts.join() === shown) return;
  shown = accounts.join();
  account = accounts[0];
  $("#wallet").textContent = account ? short(account) : "Connect wallet";
  watchers.forEach((watcher) => watcher(account));
}

/** Take the first wallet that shows up. If it knows this page from an earlier visit, nobody has to be asked again. */
function meet(found) {
  if (provider || !found) return;
  provider = found;
  provider.on?.("accountsChanged", changed);
  provider.request({ method: "eth_accounts" }).then(changed, () => {});
}
meet(window.ethereum);
window.addEventListener("eip6963:announceProvider", ({ detail }) => meet(detail.provider));
window.dispatchEvent(new Event("eip6963:requestProvider"));

/** A question to the wallet. */
const ask = (method, params) => provider.request({ method, params }).catch((error) => {
  throw error.code === -32002 ? new Error("Your wallet still waits for an answer to an earlier question. Open it.") : error;
});

export async function connectWallet() {
  if (!provider) throw new Error("No wallet found in this browser. On a phone, open this page inside your wallet's app. The practice round needs none.");
  changed(await ask("eth_requestAccounts"));
  await comeOver();
  return account;
}
/** Lets the visitor pick another account. A wallet shows a page only the accounts that were picked for it, so switching
 *  over in the wallet is not enough. */
export async function chooseWallet() {
  await ask("wallet_requestPermissions", [{ eth_accounts: {} }]);
  changed(await ask("eth_accounts"));
  return account;
}

/** Asks the wallet to come over to our network, if it is on another. */
async function comeOver() {
  const chainId = numberToHex(chain.id);
  if (await ask("eth_chainId") === chainId) return;
  try {
    await ask("wallet_switchEthereumChain", [{ chainId }]);
  } catch (error) {
    if (error.code === 4001) throw error;
    // The words of the public list at chainid.network. About any others, wallets warn their owner.
    await ask("wallet_addEthereumChain", [{
      chainId, chainName: "BNB Smart Chain Testnet", nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
      rpcUrls: [networks[chain.id].rpc[0]], blockExplorerUrls: [networks[chain.id].explorer],
    }]);
  }
}

/** Without this, a wallet that is out of gas says so in words that nobody understands. */
async function canPay(chain, price, value = 0n, gas = 0n) {
  if (await chain.getBalance({ address: account }) <= value + gas * price) throw new Error("This wallet has too little test BNB for that. Get some at www.bnbchain.org/en/testnet-faucet");
}

const client = () => createWalletClient({ account, chain, transport: custom(provider) });
export const signMessage = (message) => client().signMessage({ message });
/** Send a call if a dry run says it works. The chain moves on in between, so it takes some more gas along. The price of
 *  gas is the network's own and a fifth more: on the test network MetaMask would offer ten times that. */
export async function write(chain, call) {
  const what = { account, ...call };
  await comeOver();
  const gasPrice = (await chain.getGasPrice() * 6n) / 5n;
  await canPay(chain, gasPrice, call.value);
  const { request } = await chain.simulateContract(what), gas = (await chain.estimateContractGas(what) * 13n) / 10n;
  await canPay(chain, gasPrice, call.value, gas);
  return client().writeContract({ ...request, gas, gasPrice });
}
