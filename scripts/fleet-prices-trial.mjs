// node --env-file=<.env> --no-warnings --import ./scripts/_register.mjs scripts/fleet-prices-trial.mjs <dir> pick <raw.json> | collect
// Trial of the monthly job: real register, real model, nothing published.
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { PRICES, candidate, collect, runIssue } from "@/lib/fleet-prices.js";

const dir = process.argv[2];
const mode = process.argv[3]; // "pick" or "collect"
const file = (n) => `${dir}/${n}.json`;
const store = {
  async get(n) { return fs.existsSync(file(n)) ? JSON.parse(fs.readFileSync(file(n), "utf8")) : null; },
  async set(n, v) { fs.writeFileSync(file(n), JSON.stringify(v)); },
};
const client = new Anthropic();
let spent = 0;
const think = async ({ model, maxTokens, system, user }) => {
  const r = await client.messages.create({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] });
  spent += r.usage.input_tokens * 3e-6 + r.usage.output_tokens * 15e-6;
  return r.content.map((c) => c.text || "").join("");
};
const now = new Date();
const cfg = { ...PRICES["fleet-magazine"] };

if (mode === "collect") {
  cfg.start = new Date(now - 8 * 36e5).toISOString();
  console.log(await collect(cfg, store, { now, deadline: Date.now() + 235_000 }));
} else {
  // The pool from the hand search, the list as it first went live (21 deals).
  if (!(await store.get("pool"))) {
    const raw = JSON.parse(fs.readFileSync(process.argv[4], "utf8"));
    const found = {};
    for (const r of Object.values(raw)) { const c = candidate(r, now); if (c) found[c.ocid] = c; }
    await store.set("pool", { through: now.toISOString(), found });
    const seed = JSON.parse(fs.readFileSync("reports/fleet-prices-picks.json", "utf8"));
    const first = ["111464","115406","111987","117491","110570","116369","111609","115664","110568","114455","111957","119672","119695","115794","113940","116830","111628","112766","117923","118650","109286"];
    await store.set("list", { picks: seed.picks.filter((p) => first.includes(p.id)), notes: seed.notes, names: {} });
  }
  let out;
  do {
    out = await runIssue({ name: "The Fleet Magazine" }, cfg, store, {
      think, now, deadline: Date.now() + 235_000,
      progress: async (s) => console.log("..", s),
      publish: async (list) => { fs.writeFileSync(file("published"), JSON.stringify(list, null, 1)); return { ok: true, trial: true }; },
    });
    console.log(out.summary);
  } while (!out.done && !out.held);
  console.log(JSON.stringify(out.refused, null, 1), "model spend $" + spent.toFixed(2));
}
