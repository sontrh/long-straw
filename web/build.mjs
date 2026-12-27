#!/usr/bin/env node
// Builds the site into dist/. Run `forge build` first: the practice round uses the compiled contracts.
import { build } from "esbuild";
import fs from "node:fs";

const here = (path) => new URL(path, import.meta.url).pathname;
const code = (file) => JSON.parse(fs.readFileSync(here(`../out/${file}.sol/${file}.json`))).bytecode.object;
fs.writeFileSync(here("practice-contracts.json"), JSON.stringify({ factory: code("StrawFactory"), portal: code("MockPortal") }));

fs.rmSync(here("../dist"), { recursive: true, force: true });
await build({
  entryPoints: [here("main.js"), here("practice-worker.js")], outdir: here("../dist"), bundle: true, splitting: true, format: "esm",
  minify: true, target: "es2022", chunkNames: "code/[name]-[hash]", define: { global: "globalThis" }, logLevel: "warning",
  plugins: [{
    // A test can point the site at a local chain: NETWORKS=file.json
    name: "networks",
    setup: ({ onLoad }) => process.env.NETWORKS && onLoad({ filter: /networks\.json$/ }, () => ({ contents: fs.readFileSync(process.env.NETWORKS, "utf8"), loader: "json" })),
  }],
});
for (const file of ["index.html", "style.css", "logo.svg", "card.jpg", "hand.svg", "fonts"]) fs.cpSync(here(file), here(`../dist/${file}`), { recursive: true });
