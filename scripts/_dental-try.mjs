// Read December's saved dental reports with a cheaper setup; compare with the hand-checked readings.
import fs from "node:fs"; import Anthropic from "@anthropic-ai/sdk";
const L = "file:///C:/Users/CIM%20Ltd/.claude/Claude%20Code%20Projects/cogent-incubator/.claude/worktrees/fix-double-publish-c4d9e0/lib/";
const { readReportTwice, stockSentences, oneEach } = await import(L + "dental-inspection-watch.js");
const D = "C:/Users/CIM Ltd/AppData/Local/Temp/claude/s/086549612783/scratchpad/dental/";
const [tag, model, effort, count, settleModel, settleEffort] = process.argv.slice(2);
const P = { "claude-sonnet-5": [2, 10], "claude-sonnet-5-5": [2, 10], "claude-haiku-5-5": [0.1, 0.5] };
const pool = JSON.parse(fs.readFileSync(D + "pool.json")), ref = JSON.parse(fs.readFileSync(D + "run.json"));
const all = Object.values(pool.reports).filter((r) => ref.readings[r.id]); const stock = stockSentences(all);
const step = all.length / Number(count); const pick = Array.from({ length: Number(count) }, (_, i) => all[Math.floor(i * step)]);
const client = new Anthropic({ maxRetries: 4 }); const use = {};
const think = async ({ system, user, maxTokens }) => {
  const third = system.startsWith("Two readers"); const m = third ? settleModel || model : model; const e = third ? settleEffort || effort : effort;
  const res = await client.messages.stream({ model: m, max_tokens: 12000, thinking: { type: "adaptive" }, output_config: { effort: e }, system, messages: [{ role: "user", content: user }] }).finalMessage();
  const k = third ? "third" : "reads"; const u = (use[k] ??= { calls: 0, in: 0, out: 0, usd: 0 }); u.calls++; u.in += res.usage.input_tokens; u.out += res.usage.output_tokens; u.usd += (res.usage.input_tokens * P[m][0] + res.usage.output_tokens * P[m][1]) / 1e6;
  if (res.stop_reason !== "end_turn") throw new Error("stopped: " + res.stop_reason);
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
};
const out = {}; let bad = 0; const q = [...pick]; const t = Date.now();
await Promise.all(Array.from({ length: 12 }, async () => { while (q.length) { const r = q.shift(); try { out[r.id] = await readReportTwice(r, think, stock); } catch (e) { bad++; if (bad < 4) console.log("fault", e.message.slice(0, 160)); } } }));
fs.writeFileSync(D + `try-${tag}.json`, JSON.stringify(out));
const s = {}; for (const part of ["short", "good"]) { let hit = 0, miss = 0, extra = 0; for (const [id, r] of Object.entries(out)) { const f = Object.keys(ref.readings[id][part]).filter((k) => !ref.dropped[part][k]?.includes(id)); const n = Object.keys(r[part]); hit += f.filter((k) => n.includes(k)).length; miss += f.filter((k) => !n.includes(k)).length; extra += n.filter((k) => !f.includes(k)).length; } s[part] = `kept ${hit}, missed ${miss}, extra ${extra}`; }
const usd = Object.values(use).reduce((a, x) => a + x.usd, 0);
console.log(tag, Object.keys(out).length, "reports", bad, "faults", Math.round((Date.now() - t) / 1000) + "s", JSON.stringify(s), JSON.stringify(use), "=> whole edition $" + ((usd / Object.keys(out).length) * all.length).toFixed(2));
process.exit(0);
