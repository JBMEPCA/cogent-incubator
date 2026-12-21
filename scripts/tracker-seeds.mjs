// Builds the first list each automatic tracker starts from, out of the lists made
// by hand on 21 December 2026. Run once; kept so the seeds can be traced.
//   node scripts/tracker-seeds.mjs <folder with the hand-made files>
import fs from "node:fs";
const dir = process.argv[2];
const J = (f) => JSON.parse(fs.readFileSync(`${dir}/${f}.json`, "utf8"));
const out = (f, d) => {
  fs.writeFileSync(`lib/${f}.json`, JSON.stringify(d));
  console.log(f, d.items.length, "items,", d.items.filter((i) => Object.keys(i.facts).length).length, "with facts,", d.free.length, "free");
};
const host = (u) => new URL(u).hostname.replace(/^www\./, "");

// ---- Gym ----
{
  const issue = J("g-2026-12-21");
  const all = ["A", "B", "C", "D"].flatMap((l) => J(`g${l}`));
  const skip = J("g-exclude");
  const used = new Set();
  const items = [];
  const pence = (v) => Math.round(Number(v) * 100);
  for (const r of issue.rows) {
    const same = all.filter((x) => !used.has(x) && x.url === r.url && [["monthly", "monthly"], ["contract", "monthly_contract"], ["offpeak", "offpeak"]].every(([f, g]) => (x[g] == null ? 0 : pence(x[g])) === r[f]));
    const src = same.find((x) => r.gym.includes(x.gym) || x.gym.includes(r.gym)) || (same.length === 1 ? same[0] : null);
    if (!src) throw new Error(`no working for ${r.gym}`);
    used.add(src);
    const facts = {};
    for (const [f, from] of [["monthly", "monthly"], ["contract", "monthly_contract"], ["offpeak", "offpeak"], ["joining", "joining"]])
      if (src[from] != null && src.quotes?.[from]) facts[f] = { v: Number(src[from]), q: src.quotes[from], url: r.url };
    const { monthly, contract, offpeak, joining, free, read, ...row } = r;
    items.push({ k: `${r.town}|${r.gym}`, pages: [r.url], read, facts, row });
  }
  const TOWN = { London: "London (Islington)", Islington: "London (Islington)", "Newcastle upon Tyne": "Newcastle", "Brighton & Hove": "Brighton", "Brighton and Hove": "Brighton" };
  for (const a of all) {
    // Looked at in December with no usable price: asked again each month.
    if (used.has(a) || !/^(no-price-published|from-price-only|unclear)$/.test(a.status || "") || skip[a.gym] || !/^https/.test(a.url || "")) continue;
    const town = TOWN[a.town] || a.town;
    const type = a.type === "mid-market" ? "mid" : a.type;
    const k = `${town}|${a.gym}`;
    if (items.some((i) => i.k === k)) continue;
    items.push({ k, pages: [a.url], read: issue.issue, facts: {}, row: { gym: a.gym, operator: a.operator || "", town, type, url: a.url, tier: "", term: "", note: "" } });
  }
  out("gym-fees-first", { issue: issue.issue, asked: issue.asked, known: [...new Set(items.map((i) => host(i.pages[0])))], items, free: issue.rows.filter((r) => r.free).map((r) => ({ k: `${r.town}|${r.gym}`, type: r.type })) });
}

// ---- Retail ----
{
  const issue = J("r");
  const csv = fs.readFileSync(`${dir}/r.csv`, "utf8").replace(/^\ufeff/, "").trim().split(/\r?\n/).slice(1).map((l) => [...l.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"')));
  const items = issue.rows.map((r) => {
    const facts = {};
    for (const [, f, , q, url] of csv.filter((c) => c[0] === r.retailer)) facts[f] = { v: r[f], q, url };
    if (r.previous && !facts.previous) throw new Error(r.retailer);
    const { rate, london, ages, from, previous, future, futureLondon, futureFrom, discount, paidBreaks, free, read, ...row } = r;
    return { k: r.retailer, pages: [...new Set(Object.values(facts).map((x) => x.url))], read, facts, row };
  });
  const skipped = ["grocery", "fashion", "home"].flatMap((f) => J(`r-${f}`)).filter((r) => r.skip && !/barred|terms|refus/i.test(r.skip) && !items.some((i) => i.k === r.retailer)).map((r) => ({ retailer: r.retailer, sector: r.sector }));
  out("retail-pay-first", { issue: issue.issue, looked: issue.looked, minimum: issue.minimum, known: [...new Set(items.flatMap((i) => i.pages.map(host)))], skipped, items, free: issue.rows.filter((r) => r.free).map((r) => ({ k: r.retailer, sector: r.sector })) });
}

// ---- Senior ----
{
  const picks = JSON.parse(fs.readFileSync("reports/village-tracker-picks.json", "utf8")).rows;
  const issue = JSON.parse(fs.readFileSync("reports/village-tracker-2026-12-21.json", "utf8"));
  const proof = Object.fromEntries(picks.map((p) => [`${p.name}|${p.town}`, p]));
  const items = issue.rows.map((r) => {
    const p = proof[`${r.name}|${r.town}`];
    const facts = {};
    for (const f of ["stage", "homes", "opening", "price", "charge", "model"]) if (r[f]) facts[f] = { v: r[f], q: p[`${f}_quote`], url: "" };
    const { stage, homes, opening, price, charge, model, free, read, more, ...row } = r;
    return { k: `${r.name}|${r.town}`, pages: [...new Set([r.url, ...(more || [])])], read, facts, row };
  });
  out("village-tracker-first", { issue: issue.issue, known: [...new Set(items.flatMap((i) => i.pages.map(host)))], items, free: issue.rows.filter((r) => r.free).map((r) => ({ k: `${r.name}|${r.town}`, stage: r.stage, type: r.type })) });
}
