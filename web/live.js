// Live draws: the list, and the page of one draw.
import { formatUnits, isAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { connect, mineSalt, networks, readClaims, readDraw, readEntrants, readLaunchers, strawAbi, tokenAbi, ZERO } from "../js/chain.js";
import { bytesToHex, hexToBytes } from "../js/curve.js";
import { fetchRound, randomness, roundAt, timeOf, uncompress } from "../js/drand.js";
import { comeForward, whoCame } from "../js/forward.js";
import { publishClaim } from "../js/nostr.js";
import { boxCount, boxMembers, chanceOf, lengthOf } from "../js/straw.js";
import { makeClaim, strawFor, ticketFromFile, ticketFromSignature, ticketMessage, ticketToFile } from "../js/ticket.js";
import { clock, copy, el, fist, percent, place, reason, save, short, show, table, toast, wait } from "./ui.js";
import { address, connectWallet, signMessage, write } from "./wallet.js";

const CHAIN = 97, DAY = 86_400, network = networks[CHAIN];
export const client = connect(CHAIN);
const now = () => Date.now() / 1000;
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const SAY = { open: "open", drawing: "waiting for the beacon", claiming: "claiming", ready: "ready to launch", launched: "launched", calledOff: "called off" };
const link = (kind, value, text = short(value)) => el("a", { href: `${network.explorer}/${kind}/${value}`, target: "_blank", rel: "noopener" }, text);

const quotes = new Map();
async function quoteOf(token) {
  const known = network.quotes[token];
  if (known) return known;
  if (!quotes.has(token)) quotes.set(token, { symbol: await client.readContract({ address: token, abi: tokenAbi, functionName: "symbol" }) });
  return quotes.get(token);
}
const amount = (value) => Number(formatUnits(value, 18)).toLocaleString("en", { maximumFractionDigits: 4 });

export async function drawList(root) {
  if (!network.factory) return show(root, el("p", "No draws are live yet."));
  show(root, el("p", el("span.wait"), "Reading the chain…"));
  const draws = await Promise.all((await readLaunchers(client, network.factory)).map((launcher) => readDraw(client, launcher)));
  if (!draws.length) return show(root, el("p", "No draws yet. ", el("a", { href: "#/new" }, "Start the first one.")));
  show(root, await Promise.all(draws.map(async (draw) => {
    const quote = await quoteOf(draw.config.quoteToken);
    const timing = { open: `Entries close in ${clock(draw.closesAt - now())}`, claiming: `${clock(draw.claimsEnd - now())} left to show straws` }[draw.stage];
    return el("a.card.sheet", { href: `#/draw/${draw.launcher}` },
      el("h3", el("span", draw.config.name), el(`span.tag.${draw.stage}`, SAY[draw.stage])),
      el("p", `${draw.entrantCount} tickets at ${amount(draw.config.ticketPrice)} ${quote.symbol} for ${draw.seats} seats`),
      el("p.small", timing ?? `${draw.claimCount} straws shown, ${draw.seatsTaken} seats taken`));
  })));
}

// Tickets stay in this browser until their owner saves them.
const slot = (launcher, wallet) => `long-straw:${CHAIN}:${launcher}:${wallet}`.toLowerCase();
const keep = (wallet, ticket, extra = {}) => localStorage.setItem(slot(ticket.launcher, wallet), JSON.stringify({ file: ticketToFile(ticket), ...extra }));
function kept(launcher, wallet) {
  const saved = JSON.parse(localStorage.getItem(slot(launcher, wallet)) ?? "null");
  return saved && { ...saved, ticket: ticketFromFile(saved.file) };
}

// The keys of the wallets that were made here. The browser inside a wallet's app may not save files, and then the money
// would be gone with the page.
const MADE = `long-straw:${CHAIN}:wallets`;
const madeHere = () => JSON.parse(localStorage.getItem(MADE) ?? "{}");

/** @param came  the proof of somebody who came forward, if there is one in the link */
export function drawPage(root, launcher, came) {
  let alive = true, draw, entrants = [], claims = [], quote, shown, stale = false, working = false, chosen = null, typed = "";
  const mine = el(".sheet.dark"), everyone = el(".sheet"), head = el("div"), forward = el("div"), check = el("section.sheet", { hidden: true, style: { "margin-top": "22px" } });
  show(root, el("p", el("span.wait"), "Reading the chain…"));

  const button = (text, action, style = "") => {
    const node = el("button", { type: "button", className: style, onclick: async () => {
      if (working) return;
      working = node.disabled = true;
      try { await action(node); } catch (error) { toast(reason(error)); }
      working = false;
      await refresh(true).catch(() => {});
    } }, text);
    return node;
  };
  const sent = async (hash) => {
    // Two blocks more than needed: a public node is many machines, and the next question may go to one that is behind.
    const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 3 });
    if (receipt.status !== "success") throw new Error("The chain refused that transaction.");
  };
  const call = async (functionName, args, value) => sent(await write(client, { address: launcher, abi: strawAbi, functionName, args, value }));

  async function refresh(force) {
    draw = await readDraw(client, launcher);
    quote = await quoteOf(draw.config.quoteToken);
    const over = ["launched", "calledOff"].includes(draw.stage), unpaid = (list) => over && list.some(({ settled }) => !settled);
    if (force || entrants.length !== draw.entrantCount || (!BigInt(draw.seed) && unpaid(entrants))) entrants = await readEntrants(client, draw);
    if (force || claims.length !== draw.claimCount || unpaid(claims)) claims = await readClaims(client, draw);
    if (!alive) return;
    if (!shown) show(root, head, forward, el(".two", mine, everyone), check);
    drawHead();
    const before = shown;
    shown = [draw.stage, now() > timeOf(draw.round) + 1, draw.entrantCount, draw.claimCount, [...entrants, ...claims].filter(({ settled }) => settled).length, address()].join();
    if (force || before !== shown) {
      drawEveryone();
      if (came && BigInt(draw.seed)) drawForward();
      stale = true;
    }
    // Not while something is under way, or while somebody is typing. Then later.
    if (stale && !working && (force || document.activeElement?.tagName !== "INPUT")) {
      stale = false;
      await drawMine();
    }
    if (!check.childNodes.length && BigInt(draw.seed)) drawCheck();
  }

  /** Since when the launch could have happened: nobody was left to wait for, or the time was up. */
  const readySince = () => (claims.length === draw.entrantCount ? Math.min(draw.claimsEnd, ...claims.slice(-1).map(({ time }) => time)) : draw.claimsEnd);

  function drawHead() {
    const { config } = draw, odds = draw.entrantCount ? Math.min(1, draw.seats / draw.entrantCount) : 1;
    const steps = [["Open", ["open"]], ["Beacon", ["drawing"]], ["Claims", ["claiming"]], ["Launch", ["ready"]], ["Trading", ["launched"]]];
    const place = steps.findIndex(([, names]) => names.includes(draw.stage));
    const next = {
      open: `Entries close in ${clock(draw.closesAt - now())}.${draw.entrantCount < 8 ? ` It takes 8 tickets for a draw: ${8 - draw.entrantCount} to go.` : ""}`,
      drawing: now() < timeOf(draw.round) ? `drand's round ${draw.round.toLocaleString("en")} decides. It comes out in ${clock(timeOf(draw.round) - now())}.` : "The beacon is out. Somebody has to bring it here.",
      claiming: `The ${draw.seats} longest straws shown in the next ${clock(draw.claimsEnd - now())} win.`,
      ready: now() < readySince() + 180 ? "All seats are known. The launch can happen now."
        : `All seats are known, but Flap has not taken the launch so far. That happens when too little money came together. If there is no launch in the next ${clock(draw.claimsEnd + DAY - now())}, everyone gets their money back.`,
      launched: "The token trades on PancakeSwap.",
      calledOff: BigInt(draw.seed) ? "There was no launch. Whoever shows their straw gets their money back, at any time." : "There was no draw. Everyone gets everything back.",
    }[draw.stage];
    show(head, el("h1", `${config.name} `, el("span.small", config.symbol)),
      draw.stage !== "calledOff" && el("ol.stages", steps.map(([name], i) => el("li", { className: i < place ? "done" : i === place ? "now" : "" }, name))),
      el("p.lead", next),
      el("dl.facts", [
        ["Ticket", `${amount(config.ticketPrice)} ${quote.symbol}`], ["Seats", String(draw.seats)], ["Tickets so far", String(draw.entrantCount)],
        [draw.stage === "open" ? "Chance of a seat so far" : "Chance of a seat", percent(odds)], ["Time to show straws", clock(Number(config.claimWindow))], ["Trading tax", `${Number(config.taxBps) / 100}%`],
      ].map(([name, value]) => el("div", el("dt", name), el("dd", value)))),
      config.gate !== ZERO && el("p.note", "Only holders of ", link("address", config.gate), " can enter."),
      el("p.small", "Contract ", link("address", launcher), ", started by ", link("address", draw.creator), draw.token !== ZERO && [", token ", link("token", draw.token)], "."));
  }

  function drawEveryone() {
    const late = claims.filter(({ time, seat }) => !seat && time > draw.claimsEnd).length, missing = now() > draw.claimsEnd ? draw.entrantCount - claims.length : 0;
    show(everyone, el("h2", "Everyone sees"),
      claims.length ? [
        el("p", `${claims.length} of ${draw.entrantCount} straws are on the table, longest first. The ${draw.seats} longest win.${late ? ` ${late} came too late for a seat.` : ""}${missing ? ` ${missing} ${missing > 1 ? "are" : "is"} still missing, and the money behind ${missing > 1 ? "them" : "it"} waits.` : ""}`),
        el("ul.straws", table(claims, draw.seats, { end: draw.claimsEnd })),
        el("h3", { style: { "margin-top": "20px" } }, "Who entered"),
      ] : el("p", draw.entrantCount ? "Who entered:" : "Nobody has entered yet."),
      el("ul.crowd", entrants.map(({ wallet }) => el("li", { className: same(wallet, address()) ? "me" : "" }, short(wallet)))));
  }

  function drawForward() {
    const who = whoCame(came, { ...draw, keys: entrants.map(({ key }) => key) }), claim = who && claims.find(({ straw }) => straw === who.straw);
    if (!who) return show(forward, el("p.note.forward", "This link is not from anybody in this draw. Somebody made it up, or it was cut short."));
    const rank = claims.filter(({ straw }) => straw > who.straw).length + 1;
    show(forward, el("p.note.forward", el("b", "Somebody came forward. "), "The wallet ", link("address", entrants[who.number].wallet), ` drew a straw ${(lengthOf(hexToBytes(who.straw.slice(2))) * 100).toFixed(1)} long, `,
      claim ? [`the ${place(rank)} on the table. `, claim.seat ? ["It has a seat, for ", link("address", claim.recipient), "."] : "It has no seat."] : "and has not shown it.", " Your browser has checked the proof."));
  }

  async function drawMine() {
    const title = el("h2", "Only you know"), wallet = address();
    if (chosen) return drawClaim(title, chosen);
    if (!wallet) {
      const file = ticketInput();
      return show(mine, title, el("p", draw.stage === "open" ? "Connect a wallet on BNB Testnet to enter." : "Connect the wallet you entered with, or open your ticket file."),
        el("p.buttons", button("Connect wallet", connectWallet), draw.stage !== "open" && file));
    }
    const entered = entrants.some((each) => same(each.wallet, wallet));
    const saved = kept(launcher, wallet);
    if (draw.stage === "open" && !entered) return drawEnter(title);
    if (!entered && !saved) return show(mine, title, el("p", "This wallet has no ticket here."), el("p.buttons", ticketInput()), actions());
    if (!saved || !entrants.some(({ key }) => same(key, saved.ticket.key))) {
      return show(mine, title, el("p", "This wallet entered, but its ticket is not in this browser. Sign the same message again to get it back, or open the file."),
        el("p.buttons", button("Get my ticket back", async () => {
          const ticket = ticketFromSignature(await signMessage(ticketMessage({ chainId: CHAIN, launcher })), { chainId: CHAIN, launcher });
          if (!entrants.some(({ key }) => same(key, ticket.key))) throw new Error("This wallet signs differently each time, so only the file can bring the ticket back.");
          keep(wallet, ticket);
        }), ticketInput()));
    }
    if (!BigInt(draw.seed)) {
      return show(mine, title, el("p", draw.stage === "calledOff" ? "The draw was called off. Your whole payment goes back to this wallet." : "You are in. Come back when the straws are drawn."),
        draw.stage !== "calledOff" && el("p.note", "Your ticket is in this browser. Save it as a file to claim from another one. If both are gone, this wallet makes it again by signing the same message."),
        el("p.buttons", button("Save my ticket", async () => save(`long-straw-${draw.config.symbol}.json`, saved.file))), actions());
    }
    return drawClaim(title, saved);
  }

  const ticketInput = () => {
    const input = el("input", { type: "file", accept: ".json", hidden: true, onchange: async () => {
      try {
        const ticket = ticketFromFile(await input.files[0].text());
        if (ticket.launcher !== launcher.toLowerCase()) throw new Error("That ticket is for another draw.");
        chosen = { ticket };
        await refresh(true);
      } catch (error) { toast(reason(error)); }
    } });
    return el("span", el("button.quiet", { type: "button", onclick: () => input.click() }, "Open a ticket file"), input);
  };

  function drawEnter(title) {
    const free = quote.free, native = draw.config.quoteToken === ZERO, deposit = draw.tip + draw.gasMoney;
    const steps = ["Sign, to make your ticket", ...(native ? [] : [...(free ? ["Get free test dollars"] : []), "Allow the contract to take the price"]), "Enter"];
    const list = el("ol.todo", steps.map((step) => el("li", step)));
    const at = (index) => [...list.children].forEach((node, i) => { node.className = i < index ? "done" : i === index ? "now" : ""; });
    show(mine, title, list, el("p.small", `${native ? "The price, plus" : "On top of the price:"} ${amount(deposit)} BNB. ${amount(draw.tip)} pays whoever carries your claim to the chain; the rest comes back to your new wallet, for gas.`),
      el("p.buttons", button("Enter the draw", async () => {
        const wallet = address(), price = draw.config.ticketPrice, token = draw.config.quoteToken;
        at(0);
        const { ticket } = kept(launcher, wallet) ?? { ticket: ticketFromSignature(await signMessage(ticketMessage({ chainId: CHAIN, launcher })), { chainId: CHAIN, launcher }) };
        keep(wallet, ticket);
        if (!native) {
          const read = (functionName, args) => client.readContract({ address: token, abi: tokenAbi, functionName, args });
          at(1);
          if (free && await read("balanceOf", [wallet]) < price) await sent(await write(client, { address: token, abi: tokenAbi, functionName: "mint", args: [wallet, price] }));
          at(free ? 2 : 1);
          if (await read("allowance", [wallet, launcher]) < price) await sent(await write(client, { address: token, abi: tokenAbi, functionName: "approve", args: [launcher, price] }));
        }
        at(steps.length - 1);
        await call("enter", [ticket.key], deposit + (native ? price : 0n));
        toast("You are in.");
      })));
  }

  /** The way to the key of a wallet that was made here. For any other there is none. */
  const keyOf = (wallet) => madeHere()[wallet] && el("p.small", "You made this wallet here. ", button("Copy its key", async () => {
    await copy(madeHere()[wallet]);
    toast("Copied. Import it into your wallet app, and show it to nobody.");
  }, "link"), " if the file is gone.");

  function drawClaim(title, saved) {
    const { ticket } = saved, keys = entrants.map(({ key }) => key);
    if (!keys.some((key) => same(key, ticket.key))) return show(mine, title, el("p", "This ticket did not enter this draw."));
    const own = strawFor(ticket, draw), size = el("b", `Your straw is ${(own.length * 100).toFixed(1)} long, of 100. `);
    const hand = el(".fist", fist([0, 0, 0, 0, 0, 0, 0], 4));
    const pulled = () => hand.children[4].style.setProperty("--out", own.length);
    const claim = claims.find(({ straw }) => straw === own.straw);
    if (claim) {
      const wallet = link("address", claim.recipient), rank = claims.filter(({ straw }) => straw > own.straw).length + 1;
      const over = ["launched", "calledOff"].includes(draw.stage);
      pulled();
      return show(mine, title, hand, el("p", size, `It is the ${place(rank)} on the table.`), el("p",
        claim.seat
          ? draw.stage === "claiming" ? ["It holds a seat for ", wallet, ", as long as no longer one comes."]
            : draw.stage === "ready" ? ["You have a seat. The tokens go to ", wallet, " with the launch."]
              : draw.stage === "launched" ? ["You won. The tokens ", claim.settled ? "are" : "will be", " in ", wallet, "."]
                : ["There was no launch. Your money ", claim.settled ? "is back in " : "goes back to ", wallet, "."]
          : [draw.stage === "calledOff" ? "There was no launch." : claim.time > draw.claimsEnd ? "It came too late for a seat." : "Not among the longest.", " Your money ", claim.settled ? "is back in " : "goes back to ", wallet, "."]), keyOf(claim.recipient),
      !over && !claim.seat && !claim.settled && el("p.buttons", button("Send it now", async () => {
        const number = BigInt(claims.indexOf(claim));
        await call("settle", [number, number + 1n]);
      })), over && el("p.small", "Only you know that this straw is yours. If you want others to know, ", button("make a link that proves it", async () => {
        const proof = comeForward(ticket, { ...draw, keys }), url = `${location.href.split("#")[0]}#/draw/${launcher}/${proof}`;
        await copy(url);
        toast("Copied. Whoever gets this link sees that your ticket drew this straw, and can pass it on. It cannot be taken back.");
      }, "link"), "."), actions());
    }
    const content = el("div");
    show(mine, title, hand, content);
    const reveal = () => {
      pulled();
      const longer = claims.filter(({ straw, seat }) => seat && straw > own.straw).length;
      const chance = draw.stage === "claiming" ? chanceOf({ length: own.length, longer, unshown: keys.length - 1 - claims.length, seats: draw.seats }) : 0;
      const input = el("input", {
        placeholder: "0x… a wallet that never entered", spellcheck: false, "aria-label": "New wallet", value: typed, oninput: () => { typed = input.value; },
      });
      const visitor = address(), entered = entrants.some(({ wallet }) => same(wallet, visitor)), key = el("div");
      show(key, keyOf(typed));
      show(content, el("p", size, draw.stage !== "claiming" ? "It is too late for a seat. Your money is still yours."
        : chance ? `Your chance of a seat now: ${percent(chance)}. Nobody else can tell.` : "Too short: the seats are held by longer ones. Your money is waiting."),
      el("label", chance ? "Show it, for a new wallet" : "Send the money to a new wallet", input),
      el("p.small", { style: { margin: "8px 0 14px" } }, "No new wallet at hand? ", el("button.link", { type: "button", onclick: () => {
        const privateKey = generatePrivateKey(), { address } = privateKeyToAccount(privateKey);
        localStorage.setItem(MADE, JSON.stringify({ ...madeHere(), [address]: privateKey }));
        input.value = typed = address;
        save(`new-wallet-${address.slice(2, 8)}.json`, JSON.stringify({ address, privateKey }, null, 2));
        show(key, keyOf(address));
        toast("Saved its private key as a file. Import it into your wallet app.");
      } }, "Make one here"), " and keep the file."), key,
      el("p.buttons", button("Hand over the claim", async (node) => {
        const made = await prepare(node, input.value.trim());
        const relays = await publishClaim(CHAIN, made, network.relays);
        if (!relays) throw new Error("No relay took the claim. You can carry it yourself.");
        node.textContent = `On ${relays} relays, waiting for a carrier…`;
        for (let i = 0; i < 60; i++) {
          await wait(3000);
          // Ask for all claims and look for ours here, so that the node cannot tell which one we wait for.
          const list = await readClaims(client, await readDraw(client, launcher));
          if (list.some(({ straw }) => straw === own.straw)) return toast("Your claim is on the chain.");
        }
        throw new Error("Nobody has carried it yet. It stays on the relays. Look again later, or carry it yourself.");
      }), visitor && !entered && button("Carry it myself", async (node) => {
        const made = await prepare(node, input.value.trim());
        await call("claim", [BigInt(made.box), made.recipient, made.proof]);
      }, "quiet")),
      el("p.small", `The proof hides you among ${Math.floor(keys.length / boxCount(keys.length))} tickets or more. `,
        entered ? "Whoever carries it to the chain earns the tip. This wallet should not: everybody would see that the claim is yours." : "Whoever carries it to the chain earns the tip."));
    };
    const prepare = async (node, recipient) => {
      if (!isAddress(recipient)) throw new Error("That is not an address.");
      if (entrants.some(({ wallet }) => same(wallet, recipient))) throw new Error("UseANewWallet");
      node.textContent = "Proving…";
      await wait(30);
      return makeClaim(ticket, { ...draw, keys }, recipient);
    };
    if (saved.seen) return reveal();
    show(content, el("p", "Your straw is fixed. Only you can work it out."), el("p.buttons", el("button", { type: "button", onclick: () => {
      saved.seen = true;
      if (address() && !chosen) keep(address(), ticket, { seen: true });
      reveal();
    } }, "Pull my straw")), actions());
  }

  /** What anybody can do to move the draw along. The carrier bot does the same. */
  function actions() {
    if (!address()) return null;
    if (draw.stage === "drawing" && now() > timeOf(draw.round) + 1) {
      return el("p.buttons", button("Bring the beacon", async () => {
        const { signature } = await fetchRound(draw.round);
        await call("draw", ["0x" + bytesToHex(uncompress(signature))]);
      }));
    }
    if (draw.stage === "ready") return el("p.buttons", button("Launch the token", async () => call("launch", [mineSalt(launcher)])));
    const list = BigInt(draw.seed) ? claims : entrants, first = list.findIndex(({ settled }) => !settled);
    if (["launched", "calledOff"].includes(draw.stage) && first >= 0) {
      return el("p.buttons", button("Pay everyone out", async () => call("settle", [BigInt(first), BigInt(Math.min(list.length, first + 100))])));
    }
    return null;
  }

  /** Go over the draw again, without trusting this site's words for it: beacon, boxes and lengths. */
  function drawCheck() {
    check.hidden = false;
    const list = el("ul.todo");
    const line = (ok, text) => list.append(el("li", { className: ok ? "done" : "" }, `${text}${ok ? "" : " (NO!)"}`));
    show(check, el("h2", "Check this draw"), el("p", "Your browser asks drand itself and does the sums again."), list, el("p.buttons", button("Check", async () => {
      list.replaceChildren();
      const { signature } = await fetchRound(draw.round);
      line(roundAt(draw.closesAt + 30) === draw.round, `Round ${draw.round.toLocaleString("en")} is the one promised when the draw began: the first after entries closed.`);
      line("0x" + bytesToHex(randomness(signature)) === draw.seed, "The seed in the contract is the number drand signed for that round.");
      const seed = hexToBytes(draw.seed.slice(2)), count = entrants.length;
      const boxes = await Promise.all(Array.from({ length: boxCount(count) }, (_, box) => client.readContract({ address: launcher, abi: strawAbi, functionName: "boxKeys", args: [BigInt(box)] })));
      line(boxes.every((keys, box) => keys === "0x" + boxMembers(box, count, seed).map((i) => entrants[i].key.slice(2)).join("")), `The ${count} tickets were dealt into ${boxes.length} ${boxes.length > 1 ? "boxes" : "box"} by that number alone.`);
      const inTime = claims.filter(({ time }) => time <= draw.claimsEnd).sort((a, b) => (a.straw > b.straw ? -1 : 1));
      line(inTime.every(({ seat }, i) => seat === i < draw.seats) && claims.every(({ time, seat }) => !seat || time <= draw.claimsEnd),
        `${claims.length} straws were shown, ${inTime.length} of them in time, and the ${Math.min(draw.seats, inTime.length)} longest of those have the seats.`);
      line(new Set(claims.map(({ straw }) => straw)).size === claims.length && claims.length <= count, "No straw was shown twice, and there are no more straws than tickets.");
    })));
  }

  (async () => {
    while (alive) {
      try { await refresh(); } catch (error) { if (!draw) show(root, el("p", "Cannot read this draw. ", reason(error))); }
      await wait(4000);
    }
  })();
  return { stop: () => { alive = false; }, refresh: () => draw && refresh(true) };
}

