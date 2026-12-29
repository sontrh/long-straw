// The live pages, used by a person with a wallet: start a draw, enter it, pull the straw, hand over the claim, see
// how it ended, and check it. The chain is a copy of BNB Testnet with Flap's real Portal on it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { readDraw, readEntrants, readLaunchers, tokenAbi } from "../../js/chain.js";
import { publishClaim } from "../../js/nostr.js";
import { makeClaim } from "../../js/ticket.js";
import { openSite } from "./browser.mjs";
import { setStage, USD } from "./stage.mjs";
import { giveWallet } from "./wallet.mjs";

const OTHERS = 11, stage = await setStage(8570), { client, person, enter, until, log } = stage;
const settings = JSON.parse(fs.readFileSync(new URL("../../js/networks.json", import.meta.url)));
Object.assign(settings["97"], { rpc: [stage.rpc], factory: stage.factory, relays: [stage.relay.url] });
const file = path.join(stage.folder, "networks.json");
fs.writeFileSync(file, JSON.stringify(settings));
execFileSync(process.execPath, [new URL("../../web/build.mjs", import.meta.url).pathname], { env: { ...process.env, NETWORKS: file }, stdio: "inherit" });

const { page, errors, url, close } = await openSite(8572);
const shot = async (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
const press = (name) => page.getByRole("button", { name, exact: true }).click();

const visitor = await person("0.05"), wallet = await giveWallet(page, [visitor], { chainId: 97, client });
const short = (address) => `${address.slice(0, 6)}…${address.slice(-4)}`;

// The site is updated while somebody has it open, and the part that they go to next has another name by then.
await page.goto(url);
// The rule stays in place afterwards: taking it away while the page loads again can leave that hanging.
let missing = 0;
await page.route("**/code/**", (route) => (missing++ ? route.continue() : route.fulfill({ status: 404 })));
await page.getByRole("navigation").getByRole("link", { name: "Start a draw" }).click();
await page.getByLabel("Token name").waitFor();
errors.length = 0;

await page.getByLabel("Token name").fill("Seen in a browser");
await page.getByLabel("Symbol").fill("SEEN");
await page.getByLabel("Ticket price").fill("500");
await page.getByLabel("Seats").fill("4");
await page.evaluate(() => { document.querySelector("[name=open]").options[0].value = "75"; }); // no time for five minutes
await page.getByLabel("Entries close in").selectOption({ index: 0 });
await page.getByText("exactly 2,000 USD will open the pool").waitFor();
// Flap's store for pictures is played here. Somebody who says no in the wallet and tries again stores theirs once.
let stored = 0;
await page.route("https://funcs.flap.sh/api/upload", (route) => { stored++; return route.fulfill({ json: { data: { create: "bafkreipicture" } }, headers: { "access-control-allow-origin": "*" } }); });
await page.locator("input[name=picture]").setInputFiles({ name: "straw.svg", mimeType: "image/svg+xml", buffer: fs.readFileSync(new URL("../../web/logo.svg", import.meta.url)) });
await shot("new");
wallet.no.add(1);
await press("Start the draw");
await wallet.pickWrong(() => press("Start the draw"));
await page.getByText("User rejected the request").waitFor();
await press("Start the draw");
await page.getByRole("heading", { name: "Seen in a browser" }).waitFor();
const [launcher] = await readLaunchers(client, stage.factory);
assert.equal((await readDraw(client, launcher)).config.meta, "bafkreipicture");
assert.equal(stored, 1, "the picture was stored once");
assert.ok(page.url().endsWith(launcher));
log("a draw started from the page:", launcher);

// Somebody who says no half way can go on where they stopped.
wallet.no.add(4);
await press("Enter the draw");
await page.getByText("User rejected the request").waitFor();
wallet.forgets();
await press("Enter the draw");
await page.getByText("You are in. Come back").waitFor();
assert.equal(wallet.asked.filter((method) => method === "wallet_requestPermissions").length, 1, "asked for the account once more, and only after the wallet had lost it");
assert.equal(wallet.sent.length, 4, "a draw, the test dollars, the approval and the entry, and nothing twice");
assert.equal(wallet.asked.filter((method) => method === "personal_sign").length, 1, "one signature");
assert.equal(wallet.added.chainName, "BNB Smart Chain Testnet");
// The wallet knows this page by now, so nobody has to connect it again.
await page.reload();
await page.getByText("You are in. Come back").waitFor();
assert.equal((await page.locator("#wallet").innerText()).toLowerCase(), short(visitor.account.address).toLowerCase());
const players = await Promise.all(Array.from({ length: OTHERS }, async () => enter(await person("0.01"), launcher)));
log("entered from the page, and", players.length, "others with us");
await shot("entered");
const [saved] = await Promise.all([page.waitForEvent("download"), press("Save my ticket")]);

const draw = await until(launcher, ["claiming"]), keys = (await readEntrants(client, draw)).map(({ key }) => key);
log("drawn");
// Everything in this browser is lost. The file brings the ticket back, without the wallet that entered.
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.getByRole("button", { name: "Open a ticket file" }).waitFor();
await page.locator("input[type=file]").setInputFiles(await saved.path());
await press("Pull my straw");
await page.getByText(/Your straw is .* long/).waitFor();
await shot("straw");
const input = page.getByLabel("New wallet", { exact: true });
await input.fill(visitor.account.address);
await press("Hand over the claim");
await page.getByText("Being paid here would show everyone").waitFor();
await press("Make one here");
const fresh = await input.inputValue();
await press("Hand over the claim");
await page.getByText(/It is the \w+ on the table/).waitFor();
log("the page's claim was carried");
await shot("shown");

for (const { ticket, fresh } of players) await publishClaim(97, makeClaim(ticket, { ...draw, keys }, fresh), [stage.relay.url]);
const { token } = await until(launcher, ["launched"]);
await page.getByText(/You won\. The tokens are in|Your money is back in/).waitFor();
const balance = (token) => client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [fresh] });
const won = await page.getByText("You won.").isVisible();
assert.equal(await balance(token) > 0n, won);
assert.equal(await balance(USD) > 0n, !won);
assert.equal((await readDraw(client, launcher)).seatsTaken, 4);
log(won ? "won" : "lost", "and the page says so");

// The file with the key of the new wallet was never saved, but the money is not lost.
await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
await press("Copy its key");
await page.getByText("show it to nobody").waitFor();
assert.equal(privateKeyToAccount(await page.evaluate(() => navigator.clipboard.readText())).address, fresh);

// Coming forward: a link that proves it, for somebody with no wallet and no ticket.
await press("make a link that proves it");
await page.getByText("It cannot be taken back").waitFor();
const proof = await page.evaluate(() => navigator.clipboard.readText()), reader = await page.context().browser().newPage();
await reader.goto(proof);
await reader.getByText("Your browser has checked the proof").waitFor();
const said = await reader.locator(".forward").innerText();
assert.ok(said.includes(short(visitor.account.address)) && said.includes(won ? "It has a seat" : "It has no seat"), said);
if (process.env.SHOTS) await reader.screenshot({ path: `${process.env.SHOTS}/forward.png` });
await reader.goto(proof.slice(0, -1) + (proof.endsWith("0") ? "1" : "0"));
await reader.reload();
await reader.getByText("not from anybody in this draw").waitFor();
await reader.close();
log("came forward");

await press("Check");
await page.locator(".todo li").nth(4).waitFor();
assert.equal(await page.locator(".todo li.done").count(), 5, await page.locator(".todo").innerText());
await shot("checked");
await page.goto(`${url}#/draws`);
await page.getByText("12 straws shown, 4 seats taken").waitFor();
await shot("draws");
assert.ok(!wallet.asked.some((method) => /sign/i.test(method) && method !== "personal_sign"), "the page asks for plain signatures only");
assert.deepEqual(errors, []);
await close();
log("checked in the page, too");
process.exit(0);
