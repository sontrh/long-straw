// Small helpers for building pages. Text always goes in as text, because names come from a chain anyone can write to.
import { hexToBytes } from "../js/curve.js";
import { lengthOf } from "../js/straw.js";

export const $ = (selector, root = document) => root.querySelector(selector);

/** el("p.small", {onclick}, "text", child, ...) */
export function el(name, ...rest) {
  const [tag, ...classes] = name.split(".");
  const node = document.createElement(tag || "div");
  if (classes.length) node.className = classes.join(" ");
  const props = rest[0]?.constructor === Object ? rest.shift() : {};
  for (const [key, value] of Object.entries(props)) {
    if (key === "style") for (const [name, v] of Object.entries(value)) node.style.setProperty(name, v);
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...rest.flat(9).filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export const show = (node, ...children) => node.replaceChildren(...children.flat(9).filter(Boolean));
export const short = (address) => `${address.slice(0, 6)}…${address.slice(-4)}`;
export const percent = (share) => `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clock(seconds) {
  if (seconds < 1) return "0 s";
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60), two = (a, b) => [a, b].filter((part) => !part.startsWith("0 ")).join(" ");
  if (d) return two(`${d} d`, `${h} h`);
  return h ? two(`${h} h`, `${m} min`) : two(`${m} min`, `${s} s`);
}

let hide;
export function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(hide);
  hide = setTimeout(() => node.classList.remove("show"), 5000);
}

export function save(name, text) {
  const link = el("a", { href: URL.createObjectURL(new Blob([text], { type: "application/json" })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Not every browser lets a page write to the clipboard. */
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); } catch { prompt("Copy this:", text); }
}

/** The fist: how far each straw sticks out, 0 to 1. `mine` is the index of the golden one. */
export function fist(outs, mine = -1) {
  return outs.map((out, i) => el("i", {
    className: i === mine ? "mine" : "", style: { "--out": out, "--tilt": `${(i - (outs.length - 1) / 2) * 3.2}deg` },
  }));
}

/** The straws on the table, longest first. Once all seats are taken, a line marks what it takes to get one. */
export function table(claims, seats, { fresh, end = Infinity } = {}) {
  const sorted = claims.map((claim) => ({ ...claim, length: lengthOf(hexToBytes(claim.straw.slice(2))) }))
    .sort((a, b) => b.length - a.length);
  const seated = sorted.filter(({ seat }) => seat), cut = seated.length < seats ? 0 : seated.at(-1).length;
  return sorted.map(({ straw, length, seat, recipient, time }) =>
    el(`li${seat ? "" : ".short"}${straw === fresh ? ".new" : ""}${cut ? ".cut" : ""}`, { style: { "--long": length, "--cut": cut } },
      el("span.lane", el("span.bar", { style: { display: "block" } })),
      el(`span.tag${seat ? ".seat" : ""}`, seat ? "seat" : time > end ? "too late" : "refund"),
      el("code", { title: recipient }, short(recipient))));
}

export const place = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** What the contract's refusals mean. */
const REASONS = {
  AlreadyClaimed: "This straw was shown before. One ticket, one straw.",
  BadProof: "The proof does not check out.",
  BadConfig: "The contract refuses these terms.",
  BadKey: "This key is not usable, or somebody has it already.",
  CreationPaused: "Flap has paused new launches.",
  LaunchLiquidityTooLow: "The pool would be smaller than Flap allows.",
  NotAllowed: "This wallet does not hold the token this draw asks for.",
  OneTicketPerWallet: "This wallet has its ticket already.",
  UseANewWallet: "This wallet entered the draw. Being paid here would show everyone how it went.",
  WrongBeacon: "This is not the beacon that was promised.",
  WrongPayment: "Not the exact price.",
  WrongStage: "Too early, or too late.",
};
export const reason = (error) => {
  const name = error?.walk?.((e) => e?.data?.errorName)?.data?.errorName ?? Object.keys(REASONS).find((key) => error?.message?.includes(key));
  return REASONS[name] ?? error?.shortMessage ?? error?.message ?? String(error);
};
