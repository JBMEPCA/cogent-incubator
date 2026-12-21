// Rehearse the Haircut Price Tracker: real shop websites, real model readings,
// real checks, and nothing saved to the database or published to the live site.
//
//   node --env-file=<.env> --no-warnings --import ./scripts/_register.mjs scripts/barber-prices-trial.mjs <folder> [first-shop] [how-many] [blind]
//
// The list goes to <folder>/issue.json and what happened to each shop to
// <folder>/run.json. Run it again to carry on where it stopped. "blind" forgets
// what the pages looked like and the old quotes, so every shop goes to the
// model, which shows how far its readings match the prices checked by hand.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { costOf } from "../lib/agents/registry.js";
import { PRICES, runList } from "../lib/barber-prices.js";

const [folder, from = "0", many = "0", blind] = process.argv.slice(2);
if (!folder) throw new Error("usage: barber-prices-trial.mjs <folder> [first-shop] [how-many] [blind]");
fs.mkdirSync(folder, { recursive: true });
const file = (name) => path.join(folder, `${name}.json`);
const store = {
  get: async (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : null),
  set: async (name, data) => fs.writeFileSync(file(name), JSON.stringify(data, null, 1)),
};

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
let cost = 0;
let calls = 0;
const think = async ({ system, user, model, maxTokens }) => {
  calls++;
  const res = await client.messages
    .stream({ model, max_tokens: maxTokens, thinking: { type: "adaptive" }, system, messages: [{ role: "user", content: user }] })
    .finalMessage();
  cost += costOf(model, res.usage);
  if (res.stop_reason === "max_tokens") throw new Error("reply cut off");
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
};

const cfg = { ...PRICES["barbering-business"] };
if (Number(many)) Object.assign(cfg, { shops: cfg.shops.slice(Number(from), Number(from) + Number(many)), fewest: 1, fewestTowns: 1, middleMove: 9 });
if (blind) cfg.first = { ...cfg.first, prints: {}, rows: cfg.first.rows.map((r) => ({ ...r, quotes: Object.fromEntries(Object.keys(r.quotes).map((k) => [k, "(not on any page)"])) })) };

for (let go = 1; go <= 8; go++) {
  const started = Date.now();
  const r = await runList({ name: "Barbering Business" }, cfg, store, {
    think,
    deadline: started + 240_000,
    progress: async (t) => console.log("  ", t),
    publish: async (issue) => fs.writeFileSync(file("issue"), JSON.stringify(issue, null, 1)),
  });
  console.log(`go ${go}: ${Math.round((Date.now() - started) / 1000)}s, ${calls} model calls, $${cost.toFixed(2)}. ${r.summary}`);
  if (r.done || r.held) break;
}
const run = await store.get("run");
if (run?.report) console.log(JSON.stringify(run.report, null, 1));
process.exit(0);
