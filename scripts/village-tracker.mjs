// Retirement Village Tracker on Senior Lifestyle Business: prove the list, then load it.
//
//   node scripts/village-tracker.mjs reports/village-tracker-picks.json out.json [--sample=15]
//   node --no-warnings --import ./scripts/_register.mjs --env-file=<.env> scripts/village-tracker.mjs --load out.json   (changes the live site)
//
// Every figure on the page has to be on the page it came from. Each row in the
// picks file carries the words it was read from (homes_quote, stage_quote and so
// on) and the pages they are on (sources). This reads those pages again, as
// plain text, and looks for each quote word for word. A stage that cannot be
// found refuses the row; any other figure that cannot be found is left blank
// and reported, never guessed. Pages a site's robots.txt keeps from us are
// never read.
//
// --sample=N rechecks N rows picked at random and prints each one's figures next
// to the words found, for a person to read through.
import fs from "node:fs";

const SLUG = "senior-lifestyle-business";
const AGENT = "CogentBot/1.0 (+https://seniorlifestylebusiness.com)";
const STAGES = ["planning", "approved", "building", "opened"];
const FACTS = {
  homes: "homes_quote",
  opening: "opening_quote",
  price: "price_quote",
  charge: "charge_quote",
  model: "model_quote",
};

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", pound: "£", ndash: "-", mdash: "-", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: "...", euro: "€" };

/** Text a person would read, folded so typography never decides a match. */
export function fold(s) {
  return String(s || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[‘’‛′`]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/…/g, "...")
    .replace(/[\s  ]+/g, " ")
    .trim()
    .toLowerCase();
}

function pageText(html) {
  const visible = html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  // Some sites build the page from data in a script, so that is searched too.
  const all = html.replace(/<[^>]+>/g, " ").replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\"/g, '"').replace(/\\\//g, "/");
  return [fold(visible), fold(all)];
}

const robotsCache = new Map();
async function allowed(url) {
  const { origin, pathname } = new URL(url);
  if (!robotsCache.has(origin)) {
    let rules = [];
    try {
      const res = await fetch(`${origin}/robots.txt`, { headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(20_000) });
      if (res.ok) {
        let mine = false;
        for (const raw of (await res.text()).split(/\r?\n/)) {
          const line = raw.replace(/#.*/, "").trim();
          const [k, ...v] = line.split(":");
          const val = v.join(":").trim();
          if (/^user-agent$/i.test(k)) mine = val === "*" || /cogentbot/i.test(val);
          else if (mine && /^disallow$/i.test(k) && val) rules.push(val);
          else if (mine && /^allow$/i.test(k) && val) rules.push("!" + val);
        }
      }
    } catch {
      rules = [];
    }
    robotsCache.set(origin, rules);
  }
  const matches = (rule) => {
    const re = new RegExp("^" + rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
    return re.test(pathname);
  };
  const rules = robotsCache.get(origin);
  const allow = rules.filter((r) => r.startsWith("!") && matches(r.slice(1))).map((r) => r.length - 1);
  const deny = rules.filter((r) => !r.startsWith("!") && matches(r)).map((r) => r.length);
  return !deny.length || Math.max(...allow, -1) >= Math.max(...deny);
}

const pages = new Map();
async function read(url) {
  if (pages.has(url)) return pages.get(url);
  let got;
  if (!(await allowed(url))) got = { error: "robots.txt says no" };
  else {
    try {
      const res = await fetch(url, { headers: { "user-agent": AGENT, accept: "text/html,*/*" }, redirect: "follow", signal: AbortSignal.timeout(45_000) });
      got = res.ok ? { texts: pageText(await res.text()) } : { error: `HTTP ${res.status}` };
    } catch (e) {
      got = { error: e.name === "TimeoutError" ? "timed out" : e.message };
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  pages.set(url, got);
  return got;
}

/** Where a quote is found, or null. */
async function find(quote, urls) {
  const q = fold(quote);
  if (!q) return null;
  for (const url of urls) {
    const page = await read(url);
    if (page.texts?.some((t) => t.includes(q))) return url;
  }
  return null;
}

/** A figure must be in its own quote, so a quote cannot carry the wrong number. */
function figureInQuote(key, row) {
  const q = fold(row[FACTS[key]]).replace(/,/g, "");
  if (key === "homes") return new RegExp(`\\b${row.homes}\\b`).test(q);
  if (key === "price") return q.includes(String(row.price)) || q.includes(`£${row.price / 1000}k`) || q.includes(String(row.price).replace(/000$/, ",000"));
  return true;
}

async function prove(from, to, sample) {
  const picks = JSON.parse(fs.readFileSync(from, "utf8"));
  const rows = [];
  const refused = [];
  const blanked = [];
  const unread = new Set();

  for (const row of picks.rows) {
    const urls = row.sources || [];
    const label = `${row.name}, ${row.town} (${row.operator})`;
    if (!STAGES.includes(row.stage) || !urls.length) {
      refused.push(`${label}: no stage or no source`);
      continue;
    }
    const stageAt = await find(row.stage_quote, urls);
    if (!stageAt) {
      refused.push(`${label}: stage words not found ("${String(row.stage_quote).slice(0, 80)}")`);
      for (const u of urls) if (pages.get(u)?.error) unread.add(`${u}: ${pages.get(u).error}`);
      continue;
    }
    const out = { ...row, url: row.url || stageAt, found: { stage: stageAt } };
    for (const [key, quoteKey] of Object.entries(FACTS)) {
      if (!row[key] || (Array.isArray(row[key]) && !row[key].length)) continue;
      const at = row[quoteKey] && figureInQuote(key, row) ? await find(row[quoteKey], urls) : null;
      if (at) out.found[key] = at;
      else {
        blanked.push(`${label}: ${key} "${row[key]}" not proven`);
        out[key] = key === "homes" || key === "price" ? 0 : "";
        if (key === "price") out.price_for = "";
      }
    }
    rows.push(out);
  }

  console.log(`${rows.length} proven, ${refused.length} refused, ${blanked.length} figures left blank`);
  if (refused.length) console.log(`\nRefused:\n- ${refused.join("\n- ")}`);
  if (blanked.length) console.log(`\nLeft blank:\n- ${blanked.join("\n- ")}`);
  if (unread.size) console.log(`\nCould not read:\n- ${[...unread].join("\n- ")}`);

  if (sample) {
    const pool = [...rows];
    console.log(`\n--- Recheck of ${Math.min(sample, pool.length)} rows picked at random ---`);
    for (let i = 0; i < sample && pool.length; i++) {
      const r = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      console.log(`\n${r.name}, ${r.town} (${r.operator}) -> ${r.stage}`);
      for (const [key, at] of Object.entries(r.found)) {
        const q = key === "stage" ? r.stage_quote : r[FACTS[key]];
        console.log(`  ${key}: ${JSON.stringify(key === "stage" ? r.stage : r[key])}  <- "${q}"  [${at}]`);
      }
    }
  }

  const issue = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/London" });
  const keep = ["name", "operator", "town", "county", "nation", "type", "homes", "stage", "opening", "price", "price_for", "charge", "model", "url", "read", "free", "why"];
  const clean = rows.map((r) => Object.fromEntries(keep.map((k) => [k, Array.isArray(r[k]) ? r[k].join(", ") : r[k] ?? ""])));
  if (to) {
    fs.writeFileSync(to, JSON.stringify({ issue, rows: clean }, null, 1));
    fs.writeFileSync(to.replace(/\.json$/, ".proof.json"), JSON.stringify({ issue, refused, blanked, rows }, null, 1));
    console.log(`\nWritten to ${to}`);
  }
  if (refused.length) process.exitCode = 2;
}

async function load(file) {
  const { getSiteContext } = await import("@/lib/site.js");
  const wordpress = (await getSiteContext(SLUG))?.creds?.wordpress;
  if (!wordpress?.url) throw new Error(`no WordPress credential for ${SLUG}`);
  const res = await fetch(`${wordpress.url.replace(/\/$/, "")}/wp-json/senior/v1/villages`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${wordpress.username}:${wordpress.appPassword}`).toString("base64")}`,
      "content-type": "application/json",
      "user-agent": "CogentBot/1.0",
    },
    body: fs.readFileSync(file, "utf8"),
    signal: AbortSignal.timeout(60_000),
  });
  console.log(res.status, await res.text());
  if (!res.ok) process.exitCode = 1;
}

const [, self, a, b, c] = process.argv;
if (/village-tracker\.mjs$/.test(self || "")) {
  const sample = Number((c || "").match(/^--sample=(\d+)$/)?.[1] || 0);
  await (a === "--load" ? load(b) : prove(a, b, sample));
}
