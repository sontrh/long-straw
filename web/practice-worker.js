// Runs the practice chain and the 15 strangers, away from the page so that it stays smooth.
import { parseEther } from "viem";
import { strawAbi } from "../js/chain.js";
import { bytesToHex } from "../js/curve.js";
import { fetchRound, randomness, roundAt, timeOf, uncompress } from "../js/drand.js";
import { makeClaim, randomTicket, strawFor } from "../js/ticket.js";
import contracts from "./practice-contracts.json";
import { CHAIN, PracticeChain } from "./engine.js";

const STRANGERS = 15, SEATS = 4, PRICE = parseEther("0.1");
const address = () => "0x" + bytesToHex(crypto.getRandomValues(new Uint8Array(20)));
const now = () => Date.now() / 1000;
const tell = (event, detail) => postMessage({ event, detail });

let chain, draw, players, strangers, last, hurry;
let line = Promise.resolve(); // the chain does one thing at a time, in the order it was asked
const next = (job) => (line = line.then(job, job));

const actions = {
  /** Start a draw, let everybody in, and close it. The beacon that decides is a few seconds away. */
  async enter(key) {
    const round = roundAt(now() + 9), closesAt = timeOf(round) - 30;
    chain = await PracticeChain.start(contracts, closesAt - 60);
    const launcher = await chain.createDraw({ price: PRICE, seats: SEATS, closesAt });
    const me = { wallet: address(), key, me: true };
    players = Array.from({ length: STRANGERS }, () => ({ wallet: address(), ticket: randomTicket({ chainId: CHAIN, launcher }) }));
    players.splice(Math.floor(Math.random() * (STRANGERS + 1)), 0, me);
    for (const player of players) {
      const { gas } = await chain.enter(player.wallet, player.key ?? player.ticket.key);
      tell("entered", { wallet: player.wallet, me: player.me, gas: Number(gas) });
    }
    chain.time = closesAt + 30;
    draw = { chainId: CHAIN, launcher, seats: SEATS, keys: players.map((player) => player.key ?? player.ticket.key) };
    return { launcher, wallet: me.wallet, round, publishedAt: timeOf(round), seats: SEATS, count: players.length };
  },

  /** Fetch the promised beacon from drand and hand it to the contract. */
  async draw(round) {
    const { signature } = await fetchRound(round);
    // First the one before it, which was already public when entries closed. The contract wants none of it.
    const early = await fetchRound(round - 1).catch(() => undefined);
    let refused;
    if (early) {
      await chain.call(draw.launcher, strawAbi, "draw", ["0x" + bytesToHex(uncompress(early.signature))])
        .catch((error) => { refused = error.message; });
    }
    const { gas } = await chain.call(draw.launcher, strawAbi, "draw", ["0x" + bytesToHex(uncompress(signature))]);
    draw.seed = await chain.read(draw.launcher, "seed");
    if (draw.seed !== "0x" + bytesToHex(randomness(signature))) throw new Error("the contract disagrees with drand");
    strangers = players.filter((player) => !player.me).sort(() => Math.random() - 0.5);
    last = strangers.at(-1);
    strangers.slice(0, -1).forEach((player) => next(() => claim(player.ticket, address())));
    // One of them is slow, so that there is a claim on its way that somebody could try to steal.
    new Promise((resolve) => { hurry = resolve; }).then(() => next(() => claim(last.ticket, address())));
    return { ...draw, gas: Number(gas), refused };
  },

  claim: (secret, key, recipient) => next(() => claim({ secret, key }, recipient)),

  hurry: () => hurry(),

  /** Things a cheat would try. Each goes to the contract, and the contract's answer comes back. */
  cheat: (name, mine) => next(async () => {
    const attempt = async (box, recipient, proof) => {
      await chain.call(draw.launcher, strawAbi, "claim", [BigInt(box), recipient, proof]);
    };
    if (name === "again") {
      const again = makeClaim(mine, draw, address());
      return attempt(again.box, again.recipient, again.proof);
    }
    if (name === "steal") {
      const theirs = makeClaim(last.ticket, draw, address());
      return attempt(theirs.box, address(), theirs.proof);
    }
    if (name === "stranger") {
      // A perfectly good proof, for a crowd in which their key stands where somebody else's should.
      const outside = randomTicket(draw);
      const forged = makeClaim(outside, { ...draw, keys: [outside.key, ...draw.keys.slice(1)] }, address());
      return attempt(forged.box, forged.recipient, forged.proof);
    }
    const home = makeClaim(mine, draw, mine.wallet);
    return attempt(home.box, home.recipient, home.proof);
  }),

  launch: () => next(async () => {
    const { gas } = await chain.call(draw.launcher, strawAbi, "launch", ["0x" + "00".repeat(32)]);
    await chain.call(draw.launcher, strawAbi, "settle", [0n, BigInt(players.length)]);
    const [seats, token, pool] = await Promise.all(["seatsTaken", "token", "pool"].map((name) => chain.read(draw.launcher, name)));
    const poolMoney = await chain.native(pool), left = await chain.native(draw.launcher);
    const share = await chain.balance(token, (await claims()).find(({ seat }) => seat).recipient);
    return { seats: Number(seats), token, poolMoney: String(poolMoney), left: String(left), share: String(share), gas: Number(gas) };
  }),

  /** For the guessing game at the end. On a real chain nobody could answer this. */
  won: async (wallet) => {
    const { straw } = strawFor(players.find((player) => player.wallet === wallet).ticket, draw);
    return (await claims()).find((claim) => claim.straw === straw).seat;
  },
};

const claims = async () => {
  const count = await chain.read(draw.launcher, "claimCount");
  return (await chain.read(draw.launcher, "claims", [0n, count])).map(({ straw, recipient, seat }) => ({ straw, recipient, seat }));
};

async function claim(ticket, recipient) {
  const { box, proof, straw } = makeClaim(ticket, draw, recipient);
  const { gas } = await chain.call(draw.launcher, strawAbi, "claim", [BigInt(box), recipient, proof]);
  tell("claimed", { straw, gas: Number(gas), claims: await claims() });
}

onmessage = async ({ data: { id, name, args } }) => {
  try {
    postMessage({ id, result: await actions[name](...args) });
  } catch (error) {
    postMessage({ id, error: error.message });
  }
};
