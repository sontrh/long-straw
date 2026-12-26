// The practice round, played in a real browser from the first ticket to the launch. Needs the internet: the random
// number comes from drand. Takes about a minute.
import assert from "node:assert/strict";
import { openSite } from "./browser.mjs";

const { page, errors, url, close } = await openSite(8561);
const shot = async (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
const press = (name) => page.getByRole("button", { name, exact: true }).click();

await page.goto(url);
await shot("home");
await page.getByRole("link", { name: "Draw a straw now" }).click();
await press("Make my ticket and enter");
await press("Pull my straw");
await shot("pulled");
await press("Show it, for a new wallet");
await page.getByText("Try to cheat").waitFor();

const refusals = [/One ticket, one straw/, /proof does not check out/, /proof does not check out/, /This wallet entered the draw/];
for (const [i, refusal] of refusals.entries()) {
  const trial = page.locator(".cheats > div").nth(i);
  await trial.getByRole("button").click();
  await trial.getByText("Refused.").waitFor();
  assert.match(await trial.locator("output").textContent(), refusal);
}
await press("Launch the token");
await page.getByText("Who won?").waitFor();
assert.equal(await page.locator(".straws li").count(), 16);
assert.equal(await page.locator(".straws .tag.seat").count(), 4, "exactly four winners");
assert.match(await page.locator("#practice").textContent(), /4 winners put 0.4 BNB into the pool.*Left in the contract: 0 BNB/);
const guesses = page.locator("section .crowd button");
assert.equal(await guesses.count(), 15);
for (let i = 0; i < 15; i++) await guesses.nth(i).click();
await page.getByText(/of 15\./).waitFor();
const mine = /Yours came \w+ of 16: you have a seat/.test(await page.locator("#practice").textContent());
assert.equal(await page.locator("section .crowd .right").count(), mine ? 3 : 4, "the page's answers agree with the contract");
await shot("played");
assert.deepEqual(errors, []);
await close();
console.log("the practice round works, from the first ticket to the launch");
process.exit(0);
