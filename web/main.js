// Which part of the page to show. Each part loads its code when it is first needed.
import { $, fist, reason, show, toast } from "./ui.js";

const views = [...document.querySelectorAll("[data-view]")];
let leave;

/** If the site was updated while this page was open, the parts that it has not loaded yet have other names by now. */
function renewed({ message }) {
  if (!/dynamically imported module|Importing a module script failed/i.test(message) || Date.now() - sessionStorage.getItem("renewed") < 60_000) return false;
  sessionStorage.setItem("renewed", Date.now());
  location.reload();
  return true;
}

async function route() {
  leave?.();
  leave = undefined;
  const [, name = "", argument, more] = location.hash.split("/"), view = { "": "home" }[name] ?? name;
  if (!views.some(({ id }) => id === view)) return location.replace("#/");
  views.forEach((node) => { node.hidden = node.id !== view; });
  document.querySelectorAll("nav a").forEach((link) => link.toggleAttribute("aria-current", link.hash === `#/${name}`));
  scrollTo(0, 0);
  try {
    if (view === "try") leave = (await import("./practice.js")).startPractice($("#practice"));
    if (view === "draws") await (await import("./live.js")).drawList($("#draw-list"));
    if (view === "new") (await import("./new.js")).newDraw($("#new-draw"));
    if (view === "draw") {
      const page = (await import("./live.js")).drawPage($("#draw-page"), argument, more);
      const { onWallet } = await import("./wallet.js");
      onWallet(page.refresh);
      leave = page.stop;
    }
  } catch (error) {
    if (!renewed(error)) toast(reason(error));
  }
}

$("#wallet").addEventListener("click", async () => {
  try {
    const { address, chooseWallet, connectWallet } = await import("./wallet.js");
    await (address() ? chooseWallet : connectWallet)();
  } catch (error) {
    toast(reason(error));
  }
});

// The fist on the front page: point at a straw and it slides out.
const hand = $("#hero-fist"), lengths = [0.35, 0.1, 0.55, 0.2, 0.98, 0.42, 0.08], long = 4;
show(hand, fist(lengths.map(() => 0), long));
setTimeout(() => { hand.children[long].style.setProperty("--out", lengths[long]); }, 700);
[...hand.children].forEach((straw, i) => {
  straw.addEventListener("pointerenter", () => straw.style.setProperty("--out", lengths[i]));
  straw.addEventListener("pointerleave", () => straw.style.setProperty("--out", i === long ? lengths[long] : 0));
});

window.addEventListener("hashchange", route);
route();
