// The practice round's page. The work happens in practice-worker.js.
import { formatEther, formatUnits } from "viem";
import { bytesToHex } from "../js/curve.js";
import { chanceOf } from "../js/straw.js";
import { randomTicket, strawFor } from "../js/ticket.js";
import { clock, el, fist, percent, place, reason, short, show, table, toast, wait } from "./ui.js";

const STAGES = ["Enter", "Draw", "Claim", "Launch", "Look for a winner"];

export function startPractice(root) {
  const worker = new Worker(new URL("practice-worker.js", document.baseURI), { type: "module" });
  const waiting = new Map(), listeners = {};
  let serial = 0;
  worker.onmessage = ({ data }) => {
    if (data.event) return listeners[data.event]?.(data.detail);
    const { resolve, reject } = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) reject(new Error(data.error));
    else resolve(data.result);
  };
  worker.onerror = (event) => toast(`The practice round stopped: ${event.message}`);
  const ask = (name, ...args) => new Promise((resolve, reject) => {
    waiting.set(++serial, { resolve, reject });
    worker.postMessage({ id: serial, name, args });
  });

  // The two halves of the page: what the player knows, and what the chain shows.
  const stages = el("ol.stages", STAGES.map((name) => el("li", name)));
  const mine = el(".sheet.dark"), everyone = el(".sheet"), extra = el("div");
  const crowd = el("ul.crowd"), record = el("ul.straws"), facts = el("p.small"), side = el("div");
  show(root, stages, el(".two", el(".stack", mine, side), everyone), extra);
  const at = (index) => [...stages.children].forEach((node, i) => { node.className = i < index ? "done" : i === index ? "now" : ""; });
  const busy = (text) => el("p", el("span.wait"), text);

  let ticket, draw, me, own, fresh, claims = [], claimed = false, won = false;
  const button = (text, action, kind = "button") => {
    const node = el(kind, { type: "button", onclick: async () => {
      node.disabled = true;
      try { await action(); } catch (error) { toast(reason(error)); node.disabled = false; }
    } }, text);
    return node;
  };

  // 1. Enter
  at(0);
  show(mine, el("h2", "Only you know"), el("p", "Make a ticket. It is a random number that never leaves this page. Its public half goes into the draw."), button("Make my ticket and enter", enter));
  show(everyone, el("h2", "Everyone sees"), el("p", "Nobody has entered yet."), el("p.small", "Four seats. A ticket costs 0.1 practice BNB."));

  async function enter() {
    ticket = randomTicket({ chainId: 97, launcher: "0x" + "00".repeat(20) });
    show(mine, el("h2", "Only you know"), secret(), busy("Entering, with 15 strangers…"));
    show(everyone, el("h2", "Everyone sees"), el("p", "Who entered:"), crowd, facts);
    listeners.entered = ({ wallet, gas }) => {
      crowd.append(el("li", short(wallet)));
      facts.textContent = `${crowd.children.length} tickets. Each wallet gave one public key. Entering costs ${gas.toLocaleString("en")} gas.`;
    };
    draw = await ask("enter", ticket.key);
    me = draw.wallet;
    [...crowd.children].find((node) => node.textContent === short(me)).className = "me";
    await countdown();
  }

  const secret = () => {
    const hex = ticket.secret.toString(16).padStart(64, "0"), code = el("code", "•".repeat(24));
    return el("p", "Your secret: ", code, " ", el("button.link", { type: "button", onclick: () => { code.textContent = `${hex.slice(0, 24)}…`; } }, "look"));
  };

  // 2. Draw
  async function countdown() {
    at(1);
    const left = el("b");
    show(mine, el("h2", "Only you know"), secret(), el("p", "You are the golden wallet. Entries are closed."),
      el("p", "The draw will be decided by drand's round ", el("b", draw.round.toLocaleString("en")), ". It comes out in ", left, ". Until then nobody on earth knows it."));
    for (let rest; (rest = draw.publishedAt + 1 - Date.now() / 1000) > 0;) {
      left.textContent = clock(Math.ceil(rest));
      await wait(200);
    }
    show(mine, el("h2", "Only you know"), secret(), busy("Fetching the beacon from drand…"));
    listeners.claimed = (news) => {
      claims = news.claims;
      record.replaceChildren(...table(claims, draw.seats, { fresh: news.straw }));
      facts.textContent = `${claims.length} of ${draw.count} straws shown. ` +
        (claims.length < draw.seats ? "There are free seats still." : "The red line is what it takes to hold a seat now.") +
        ` Checking one claim costs ${news.gas.toLocaleString("en")} gas.`;
      launchable();
    };
    draw = { ...draw, ...await ask("draw", draw.round) };
    show(everyone, el("h2", "Everyone sees"),
      el("p", "The beacon: ", el("code", `${draw.seed.slice(0, 22)}…`), " ", draw.refused && "We offered the contract the round before this one first. It refused."),
      el("p", `The straws on the table, longest first, and the new wallets they were shown for. The ${draw.seats} longest win.`), record, facts);
    pull();
  }

  // 3. Claim
  function pull() {
    at(2);
    own = strawFor(ticket, draw);
    const hand = el(".fist", fist([0, 0, 0, 0, 0, 0, 0], 4));
    const say = el("p", "The beacon and your secret together fix your straw. Only you can work it out.");
    const act = el("p.buttons", button("Pull my straw", async () => {
      hand.children[4].style.setProperty("--out", own.length);
      await wait(900);
      const longer = claims.filter(({ straw }) => straw > own.straw).length;
      const chance = chanceOf({ length: own.length, longer, unshown: draw.count - 1 - claims.length, seats: draw.seats });
      say.replaceChildren(el("b", `Your straw is ${(own.length * 100).toFixed(1)} long, of 100.`),
        ` ${longer ? `${longer} longer ${longer > 1 ? "ones are" : "one is"} on the table` : "None on the table is longer"}. Your chance of a seat now: ${percent(chance)}. Nobody else can tell.`);
      act.replaceChildren(button("Show it, for a new wallet", claimNow));
    }));
    show(mine, el("h2", "Only you know"), hand, say, act);
  }

  async function claimNow() {
    fresh = "0x" + bytesToHex(crypto.getRandomValues(new Uint8Array(20)));
    show(mine, el("h2", "Only you know"), busy(`Proving that one of the ${draw.count} keys is yours…`));
    await ask("claim", ticket.secret, ticket.key, fresh);
    show(mine, el("h2", "Only you know"),
      el("p", "Your straw is on the table, for the wallet ", el("code", short(fresh)), ". Nobody has seen that wallet before. It got a little BNB for gas."),
      el("p", `The proof says: "one of these ${draw.count} keys is mine, and this is its straw". The contract knows it is true, and not whose it is. `,
        el("button.link", { type: "button", onclick: () => {
          [...record.children].find((row) => row.lastChild.title === fresh).classList.toggle("me");
        } }, "Which line is mine?")));
    show(side, cheats());
    claimed = true;
    launchable();
    setTimeout(() => ask("hurry"), 15_000);
  }

  function cheats() {
    const tries = [
      ["again", "Claim a second time with your ticket, for another wallet"],
      ["steal", "Catch a stranger's claim on its way and put your own wallet in"],
      ["stranger", "Claim without having entered"],
      ["home", "Take your refund in the wallet you entered with"],
    ];
    return el(".sheet", el("h2", "Try to cheat"), el(".cheats", tries.map(([name, text]) => {
      const answer = el("output");
      return el("div", el("span", text), button("Try", async () => {
        answer.textContent = "…";
        try {
          await ask("cheat", name, { secret: ticket.secret, key: ticket.key, wallet: me });
          answer.textContent = "It worked. It should not have!";
        } catch (error) {
          answer.textContent = `Refused. ${reason(error)}`;
        }
        if (name === "steal") ask("hurry");
      }), answer);
    })));
  }

  // 4. Launch
  function launchable() {
    if (!claimed || claims.length < draw.count) return;
    at(3);
    const rank = claims.filter(({ straw }) => straw > own.straw).length + 1;
    won = rank <= draw.seats;
    mine.append(el("p", el("b", `All straws are shown. Yours came ${place(rank)} of ${draw.count}: ${won ? "you have a seat." : "you get your money back."}`),
      ` It goes to ${short(fresh)}, and only you know that this is you.`), button("Launch the token", launch));
  }

  async function launch() {
    const done = await ask("launch");
    at(4);
    const share = Number(formatUnits(BigInt(done.share), 18));
    show(everyone, el("h2", "Everyone sees"),
      el("p", `The token is out. ${done.seats} winners put ${formatEther(BigInt(done.poolMoney))} BNB into the pool. Each got ${share.toLocaleString("en", { maximumFractionDigits: 0 })} tokens, at the price the pool opened with. Everyone else has their money back. Left in the contract: ${done.left} BNB.`),
      record, facts);
    guess(draw.seats - (won ? 1 : 0));
  }

  // 5. Look for a winner
  function guess(winners) {
    const score = el("p"), board = el("ul.crowd");
    let tried = 0, right = 0;
    for (const node of crowd.children) {
      if (node.className === "me") continue;
      const wallet = node.dataset.wallet ?? node.textContent;
      board.append(el("li", { style: { padding: 0 } }, el("button", { type: "button", onclick: async ({ currentTarget }) => {
        const won = await ask("won", wallets.get(wallet));
        currentTarget.className = won ? "right" : "wrong";
        currentTarget.disabled = true;
        tried++;
        right += won ? 1 : 0;
        score.textContent = `${right} right of ${tried}. Guessing blind gives about ${(tried * winners / (draw.count - 1)).toFixed(1)}.`;
      } }, wallet)));
    }
    extra.prepend(el("section.sheet", { style: { "margin-top": "22px" } }, el("h2", "Who won?"),
      el("p", `Here are the wallets that entered, without yours. ${winners} of them won, and you have seen everything the chain shows. Point at a winner.`), board, score,
      el("p.small", "This page can tell you because it plays the strangers itself. On a real chain nobody could.")));
  }

  const wallets = new Map();
  const entered = (detail) => wallets.set(short(detail.wallet), detail.wallet);
  worker.addEventListener("message", ({ data }) => { if (data.event === "entered") entered(data.detail); });
  return () => worker.terminate();
}
