// Start a draw, through Flap's Portal.
import { isAddress, parseEther, parseEventLogs } from "viem";
import { encodeConfig, networks, PORTAL, portalAbi, ZERO } from "../js/chain.js";
import { client } from "./live.js";
import { el, reason, show, toast } from "./ui.js";
import { address, connectWallet, write } from "./wallet.js";

const network = networks[97];

/** Flap shows pictures and texts from its own IPFS gateway. One call stores both and returns the id the token needs. */
async function upload(picture, description, website, creator) {
  const blank = Object.fromEntries(["twitter", "telegram", "github", "youtube", "debox", "ave_community", "buy", "sell"].map((name) => [name, null]));
  const form = new FormData();
  form.append("operations", JSON.stringify({
    query: "mutation Create($file: Upload!, $meta: MetadataInput!) { create(file: $file, meta: $meta) }",
    variables: { file: null, meta: { ...blank, description, website: website || null, creator } },
  }));
  form.append("map", '{"0":["variables.file"]}');
  form.append("0", picture);
  const { data, errors } = await (await fetch("https://funcs.flap.sh/api/upload", { method: "POST", body: form })).json();
  if (!data?.create) throw new Error(errors?.[0]?.message ?? "Flap did not take the picture.");
  return data.create;
}
let stored = {};
/** Somebody who says no in the wallet and tries again does not store the same picture twice. */
async function store(picture, ...rest) {
  const what = JSON.stringify([picture.name, picture.size, picture.lastModified, ...rest]);
  if (stored.what !== what) stored = { what, id: await upload(picture, ...rest) };
  return stored.id;
}

export function newDraw(root) {
  const field = (label, hint, input) => el("label", label, input, el("small", hint));
  const text = (name, props = {}) => el("input", { name, required: true, ...props });
  const pick = (name, options, chosen) => el("select", { name }, options.map(([value, label]) => el("option", { value, selected: value === chosen }, label)));
  const estimate = el("p.note");

  const form = el("form.sheet", { onsubmit: submit, oninput: estimated },
    el(".fields",
      field("Token name", "Shown on Flap and in wallets.", text("name", { maxLength: 40 })),
      field("Symbol", "Short, in capitals.", text("symbol", { maxLength: 12 })),
      field("Tickets are paid in", "What the pool will hold too.", pick("quoteToken", Object.entries(network.quotes).map(([token, { symbol, free }]) => [token, free ? `${symbol} (free test dollars)` : symbol]))),
      field("Ticket price", "The same for everyone.", text("ticketPrice", { type: "number", min: "0", step: "any", value: "500" })),
      field("Seats", "How many tickets win: the longest straws.", text("seats", { type: "number", min: "1", step: "1", value: "6" })),
      field("Entries close in", "Three days at most.", pick("open", [["300", "5 minutes"], ["900", "15 minutes"], ["3600", "1 hour"], ["86400", "1 day"], ["259200", "3 days"]], "300")),
      field("Time to show straws", "Give people a chance to come back: a day is fair, minutes are for testing.", pick("claimWindow", [["600", "10 minutes"], ["3600", "1 hour"], ["86400", "1 day"], ["259200", "3 days"]], "600")),
      field("Trading tax", "Yours for 30 days, then none. Flap asks for 1% at least.", pick("taxBps", [["100", "1%"], ["200", "2%"], ["300", "3%"], ["500", "5%"]])),
      field("Picture", "Optional. Flap stores it for the token's page.", text("picture", { type: "file", accept: "image/*", required: false })),
      field("A few words about it", "Optional, stored with the picture.", text("description", { required: false, maxLength: 500 })),
      field("Website", "Optional, stored with the picture.", text("website", { type: "url", required: false, placeholder: "https://…" })),
      field("Only for holders of", "Optional. The address of a token entrants must hold.", text("gate", { required: false, placeholder: "0x…" }))),
    estimate, el("p.buttons", el("button", { type: "submit" }, "Start the draw")));
  show(root, form);
  estimated();

  function estimated() {
    const { ticketPrice, seats, quoteToken } = Object.fromEntries(new FormData(form));
    const { symbol, free } = network.quotes[quoteToken], raise = Number(ticketPrice) * Number(seats), dollars = raise * (free ? 1 : 600);
    estimate.textContent = `If ${seats} or more people enter, exactly ${raise.toLocaleString("en")} ${symbol} will open the pool, together with half of the supply. ` +
      (dollars < 1500 ? "Flap launches nothing under 1,500 dollars, so everyone would be refunded. Raise the price or the seats."
        : dollars < 3000 ? "That is enough to launch. From 3,000 dollars on, Flap shows the token as graduated." : "That is enough to launch as graduated.");
  }

  async function submit(event) {
    event.preventDefault();
    const button = form.querySelector("button"), values = Object.fromEntries(new FormData(form));
    button.disabled = true;
    try {
      if (!network.factory) throw new Error("The contracts are not on this chain yet.");
      if (values.gate && !isAddress(values.gate)) throw new Error("The last field is not an address.");
      await connectWallet();
      button.textContent = "Starting…";
      const meta = values.picture.size ? await store(values.picture, values.description, values.website, address()) : "";
      const config = {
        name: values.name, symbol: values.symbol, meta, quoteToken: values.quoteToken, ticketPrice: parseEther(values.ticketPrice),
        seats: BigInt(values.seats), closesAt: BigInt(Math.floor(Date.now() / 1000) + Number(values.open)), claimWindow: BigInt(values.claimWindow),
        taxBps: BigInt(values.taxBps), gate: values.gate || ZERO,
      };
      const hash = await write(client, { address: PORTAL, abi: portalAbi, functionName: "newLauncher", args: [network.factory, encodeConfig(config)] });
      // Two blocks more than needed: a public node is many machines, and the next question may go to one that is behind.
      const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 3 });
      const [log] = parseEventLogs({ abi: portalAbi, eventName: "FlapNewLauncherCreated", logs: receipt.logs });
      location.hash = `#/draw/${log.args.launcher}`;
    } catch (error) {
      toast(reason(error));
    }
    button.textContent = "Start the draw";
    button.disabled = false;
  }
}
