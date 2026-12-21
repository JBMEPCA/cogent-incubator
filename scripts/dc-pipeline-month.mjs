// UK Data Centre Pipeline on Data Centre Today: the monthly update.
//
//   node --env-file=<.env> --import ./scripts/_register.mjs scripts/dc-pipeline-month.mjs check [--also <url> ...]
//   node --import ./scripts/_register.mjs scripts/dc-pipeline-month.mjs build <decisions.json>
//   node --env-file=<.env> scripts/dc-pipeline.mjs --load reports/dc-pipeline-<month>.json
//
// check  reads every source page again, reads the news and government pages since the last
//        time, and writes reports/dc-pipeline/<month>/review.html: each proposed change with
//        its proof, for a person to say yes or no to. It changes nothing else.
// build  takes the answers saved from that page and writes the next edition. It stops if
//        any proposal has no answer. Nothing goes on the site until the edition is loaded.
//
// --also reads pages you found yourself, such as a council decision. Check first that the
// site's terms allow it: only robots.txt is checked here.
// MONTH=2027-01 sets the edition's month (otherwise today's); SINCE=2026-12-01 reads the news
// from an earlier date; OUT=<folder> puts everything somewhere else, for a rehearsal.
import fs from "node:fs";
import path from "node:path";
import * as P from "../lib/dc-pipeline-month.js";

const [, , command, ...args] = process.argv;
const HOME = "reports/dc-pipeline";
const J = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const uk = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const today = uk(Date.now());
const MONTH = process.env.MONTH || today.slice(0, 7);
const ROOT = process.env.OUT || HOME;
const DIR = path.join(ROOT, MONTH);
const editions = () => fs.readdirSync("reports").filter((f) => /^dc-pipeline-\d{4}-\d{2}\.json$/.test(f)).sort();
const lastFile = path.join("reports", editions().filter((f) => f.slice(12, 19) < MONTH).at(-1) || "none");

// Sites whose robots.txt and terms were checked on 18 and 21 December 2026 and that allow
// this. {n} is the page number. "all" feeds carry every story, so only those naming a data
// centre are looked at.
const FEEDS = [
  ["datacentrereview.com", "/feed/?paged={n}"],
  ["www.constructionenquirer.com", "/tag/data-centre/feed/?paged={n}"],
  ["www.silicon.co.uk", "/tag/data-centre/feed/?paged={n}"],
  ["www.placenortheast.co.uk", "/feed/?paged={n}"],
  ["theviewfromw5.substack.com", "/feed"],
  ["www.reviewnorth.co.uk", "/rss.xml"],
  ["www.kentcurrent.news", "/feed/"],
  ["www.colnevalleypark.org.uk", "/feed/"],
  ...["www.placenorthwest.co.uk", "www.placemidlands.co.uk", "www.placeyorkshire.co.uk", "constructionmanagement.co.uk", "projectscot.com", "futurescot.com", "www.digit.fyi", "aberdeenbusinessnews.co.uk", "www.planninggeek.co.uk", "bmmagazine.co.uk", "enfielddispatch.co.uk", "www.yourharlow.com", "www.salfordnow.co.uk", "www.investmanchester.co.uk", "lbndaily.co.uk", "www.foxglove.org.uk", "www.cpreherts.org.uk", "www.cpresussex.org.uk", "www.cockburnassociation.org.uk", "kaodata.com", "greenscaledc.com"].map((h) => [h, "/?s=%22data+centre%22&feed=rss2&paged={n}"]),
];

// Pages that list decisions on many projects. What is new on them is always read.
const WATCH = ["https://blogs.gov.scot/planning-architecture/2026/12/08/planning-directorate-rolling-blog-update/"];

// ---- reading ----

const UA = "Mozilla/5.0 (compatible; DCPipelineCheck/1.0; monthly check of public announcements)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hosts = new Map();

async function fetchOne(url) {
  for (let go = 0; ; go++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "en-GB" }, signal: AbortSignal.timeout(25_000) });
      return { status: r.status, url: r.url, type: r.headers.get("content-type") || "", body: Buffer.from(await r.arrayBuffer()) };
    } catch (e) {
      if (go) return { status: 0, error: String(e.cause?.code || e.message), body: Buffer.alloc(0) };
      await sleep(2000);
    }
  }
}

/** One page at a time from each site, with a gap, and never past its robots.txt. */
function read(url) {
  const host = new URL(url).host;
  if (!hosts.has(host)) {
    const h = { queue: Promise.resolve() };
    h.robots = fetchOne(`https://${host}/robots.txt`).then((r) => {
      // No answer or a server fault is not permission.
      if (r.status === 0 || r.status >= 500) return null;
      return P.parseRobots(r.status === 200 ? r.body.toString("utf8") : "");
    });
    hosts.set(host, h);
  }
  const h = hosts.get(host);
  const job = h.queue.then(async () => {
    const robots = await h.robots;
    if (!robots) return { error: "robots.txt could not be read" };
    if (!P.allowed(robots.rules, url)) return { error: "robots.txt says no" };
    await sleep(Math.max(1500, Math.min(robots.delay, 15) * 1000));
    const r = await fetchOne(url);
    if (r.status !== 200) return { error: r.error || `answered ${r.status}`, gone: r.status === 404 || r.status === 410 };
    const raw = r.body.toString("utf8");
    const text = P.pageText(raw);
    if (text.length < 3000 && /just a moment|captcha|access denied|enable javascript and cookies/i.test(text)) return { error: "asks visitors to prove they are people" };
    return { raw, text, noModel: robots.noModel, pdf: r.type.includes("pdf") };
  });
  h.queue = job.catch(() => {});
  return job;
}

// ---- check ----

async function check() {
  const state = J(path.join(HOME, "state.json"));
  const last = J(lastFile);
  const since = process.env.SINCE || state.through;
  const also = args.includes("--also") ? args.slice(args.indexOf("--also") + 1) : [];
  fs.mkdirSync(DIR, { recursive: true });
  console.log(`${MONTH}: after the ${last.label} edition (${last.rows.length} projects), news since ${since}`);

  const keysOf = (url) => Object.keys(state.facts).filter((k) => state.facts[k].some((f) => f.url === url) && last.rows.some((r) => r.key === k));
  const out = { month: MONTH, checked: today, since, read: 0, marks: {}, reread: [], notes: { gone: [], quotes: [], person: [], unread: [], feeds: [] } };
  const toRead = [];
  const changed = [];
  const WORTH = /data[- ]?cent|planning|permission|approv|refus|appeal|inquiry|construct|decision|committee|consult|megawatt|\d ?[MG]W|substation|grid/i;

  // 1. Every web page behind the list, read again. A PDF is a finished document, so it is not.
  const known = Object.entries(state.pages).filter(([, p]) => p.type !== "pdf");
  const pages = Promise.all(
    known.map(async ([url, before]) => {
      const got = await read(url).catch((e) => ({ error: e.message }));
      const keys = keysOf(url);
      if (got.error) {
        out.notes[got.gone ? "gone" : "unread"].push({ url, keys, why: got.error });
        return;
      }
      out.read++;
      out.marks[url] = P.marksOf(got.text);
      const page = P.norm(got.text);
      for (const key of keys) {
        const lost = state.facts[key].filter((f) => f.url === url && !page.includes(P.norm(f.quote)));
        if (lost.length) out.notes.quotes.push({ url, key, quotes: lost.map((f) => `${f.field}: ${f.quote}`) });
        else out.reread.push(`${key} ${url}`);
      }
      const fresh = P.newLines(got.text, before.marks).filter((l) => WORTH.test(l));
      if (fresh.length && (keys.length || WATCH.includes(url))) changed.push({ url, keys, got, fresh });
    })
  ).then(() => {
    // A line new on two or more pages of one site is its sidebar, not news of a project.
    const seen = {};
    const at = (url, l) => `${new URL(url).host} ${P.norm(l)}`;
    for (const c of changed) for (const l of new Set(c.fresh)) seen[at(c.url, l)] = (seen[at(c.url, l)] || 0) + 1;
    for (const { url, keys, got, fresh } of changed) {
      const own = fresh.filter((l) => seen[at(url, l)] === 1);
      if (got.noModel) {
        const named = own.filter((l) => P.ABOUT.test(l));
        if (named.length) out.notes.person.push({ url, keys, what: named.slice(0, 5).map((l) => l.slice(0, 200)) });
      } else if (own.length) toRead.push({ url, key: keys.join(", "), title: got.text.split("\n")[0].slice(0, 140), published: "", text: got.text, passage: own.join("\n").slice(0, 2500) });
    }
  });

  // 2. News since last time.
  const stories = new Map();
  const add = (x) => x.url && x.date >= since && !state.pages[x.url] && P.ABOUT.test(`${x.title} ${x.about}`) && stories.set(x.url.split("#")[0], x);
  const feeds = Promise.all(
    FEEDS.map(async ([host, at]) => {
      for (let n = 1; n <= 8; n++) {
        const got = await read(`https://${host}${at.replace("{n}", n)}`).catch((e) => ({ error: e.message }));
        const items = got.error ? [] : P.feedItems(got.raw);
        if (n === 1 && !items.length) out.notes.feeds.push({ host, why: got.error || "sent no stories" });
        items.forEach(add);
        const oldest = items.map((i) => i.date).filter(Boolean).sort()[0];
        if (!items.length || !at.includes("{n}") || !oldest || oldest < since) break;
      }
    })
  );
  // 3. Government: GOV.UK's own search, and the Planning Inspectorate's open data file.
  const gov = (async () => {
    for (const q of ["data centre", "AI growth zone"]) {
      const got = await read(`https://www.gov.uk/api/search.json?q=${encodeURIComponent(`"${q}"`)}&order=-public_timestamp&count=200&fields=title,link,description,public_timestamp&filter_public_timestamp=from:${since}`);
      if (got.error) out.notes.feeds.push({ host: "www.gov.uk search", why: got.error });
      else for (const r of JSON.parse(got.raw).results) if (r.link?.startsWith("/")) add({ title: r.title, about: r.description || "", url: `https://www.gov.uk${r.link}`, date: String(r.public_timestamp).slice(0, 10) });
    }
  })();
  const nsip = (async () => {
    const got = await read("https://national-infrastructure-consenting.planninginspectorate.gov.uk/api/applications-download");
    if (got.error) return out.notes.feeds.push({ host: "Planning Inspectorate project list", why: got.error });
    const rows = P.csvRows(got.raw).filter((r) => P.ABOUT.test(`${r["Project name"]} ${r.Description}`));
    out.nsip = Object.fromEntries(rows.map((r) => [r["Project reference"], r.Stage]));
    out.notes.nsip = rows
      .filter((r) => state.nsip[r["Project reference"]] !== r.Stage)
      .map((r) => ({ name: r["Project name"], who: r["Applicant name"], place: r.Location, was: state.nsip[r["Project reference"]] || "", stage: r.Stage, ref: r["Project reference"] }));
  })();
  await Promise.all([feeds, gov, nsip]);
  console.log(`${stories.size} stories name a data centre`);

  let cost = 0;
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const { costOf } = await import("../lib/agents/registry.js");
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 4 });
  const spent = {};
  const think = async ({ step, model, maxTokens, system, user }) => {
    const res = await client.messages.stream({ model, max_tokens: maxTokens, ...(model.includes("haiku") ? {} : { thinking: { type: "adaptive" } }), system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }], messages: [{ role: "user", content: user }] }).finalMessage();
    const paid = costOf(model, res.usage, undefined, "5m");
    cost += paid;
    spent[step] = (spent[step] || 0) + paid;
    if (res.stop_reason === "max_tokens") throw new Error("a reply was cut off");
    return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  };

  const picked = stories.size ? await P.triage([...stories.values()], think) : [];
  console.log(`${picked.length} may be about a named UK site`);
  out.stories = {};
  out.weighed = [];
  const readStories = Promise.all(
    [...picked, ...also.map((url) => ({ url, title: url, date: today, hand: true }))].map(async (s) => {
      const got = await read(s.url).catch((e) => ({ error: e.message }));
      if (got.error || got.pdf) return out.notes.unread.push({ url: s.url, keys: [], why: got.error || "is a PDF, so read it yourself", title: s.title });
      out.read++;
      out.stories[s.url] = P.marksOf(got.text);
      if (got.noModel) return out.notes.person.push({ url: s.url, keys: [], what: [s.title] });
      out.weighed.push({ url: s.url, title: s.title });
      toRead.push({ url: s.url, title: s.hand ? got.text.split("\n")[0].slice(0, 140) : s.title, published: s.hand ? "" : s.date, text: got.text, passage: P.article(got.text) });
    })
  );
  await Promise.all([pages, readStories]);
  console.log(`${out.read} pages read, ${toRead.length} with something new to weigh up`);

  // Stories were sorted by their headlines; changed pages are sorted by what is new on them.
  const older = toRead.filter((p) => state.pages[p.url]);
  const worth = [...(await P.sift(older, last.rows, think)), ...toRead.filter((p) => !state.pages[p.url])];
  console.log(`${older.length} known pages changed; ${worth.length} pages in all worth a close read`);
  if (process.env.OUT) fs.writeFileSync(path.join(DIR, "pages.json"), JSON.stringify(toRead));

  const { proposals, refused } = await P.propose(worth, last.rows, think);
  Object.assign(out, { proposals, refused, cost: Math.round(cost * 100) / 100 });
  const old = new Date(Date.now() - 270 * 864e5).toISOString().slice(0, 10);
  out.notes.quiet = last.rows.filter((r) => !["opened", "refused", "withdrawn", "quashed"].includes(r.stage) && (r.latest || "") < old && !proposals.some((p) => p.key === r.key)).map((r) => ({ name: r.name, place: r.place, stage: r.stage, latest: r.latest, url: r.links[0].url }));
  fs.writeFileSync(path.join(DIR, "check.json"), JSON.stringify(out));
  fs.writeFileSync(path.join(DIR, "review.html"), review(out, last));
  console.log(`${proposals.length} proposals, ${refused.length} turned down by the checks, $${cost.toFixed(2)} (${Object.entries(spent).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")})\nOpen ${path.join(DIR, "review.html")}`);
}

// ---- the page a person answers on ----

function review(o, last) {
  const e = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const a = (url, t) => `<a href="${e(url)}" target="_blank" rel="noopener">${e(t || new URL(url).host.replace(/^www\./, ""))}</a>`;
  const name = (k) => last.rows.find((r) => r.key === k)?.name || k;
  const show = (v) => (v === null || v === undefined || v === "" ? "nothing" : v);
  const card = (p) => {
    const was = p.type === "change" ? last.rows.find((r) => r.key === p.key) : null;
    const facts = p.type === "change" ? `<p class="to"><b>${e(p.field === "mw" ? "size in MW" : p.field === "aigz" ? "AI Growth Zone" : p.field)}</b>: ${e(show(was[p.field]))} <span>to</span> <mark>${e(p.value)}</mark>${p.note ? ` (${e(p.note)})` : ""}</p>${p.field === "stage" && was.why ? `<p class="s">The note on it now will be taken off: ${e(was.why)}</p>` : ""}` : `<p class="to">${Object.entries(p.row).filter(([, v]) => v).map(([k, v]) => `<b>${e(k)}</b>: ${e(v)}`).join("<br>")}</p>`;
    return `<section data-id="${p.id}"><h3>${p.type === "new" ? "New project: " : ""}${e(p.name)}</h3>${facts}
${[p, ...p.also].map((x) => `<blockquote>${x.quotes.map((q) => `“${e(q)}”`).join("<br>")}<br>${a(x.url)} ${e(x.published || p.published)}</blockquote>`).join("")}
${p.look.length ? `<p class="warn">Check these numbers, they are not in the quotes: ${p.look.join(", ")}</p>` : ""}
<label>On the row <input name="label" value="${e(p.label)}"></label><label>In the month in brief (empty leaves it out) <textarea name="line">${e(p.line)}</textarea></label>
<div class="yn"><label><input type="radio" name="ok-${p.id}" value="yes"> Yes, change it</label><label><input type="radio" name="ok-${p.id}" value="no"> No, leave it</label></div></section>`;
  };
  const part = (title, list, row, help) => (list?.length ? `<details><summary>${title} (${list.length})</summary><p>${help}</p><ul>${list.map((x) => `<li>${row(x)}</li>`).join("")}</ul></details>` : "");
  const n = o.notes;
  return `<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Data centre pipeline, ${o.month}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:820px;margin:0 auto;padding:24px 16px 120px;color:#0d1321;background:#f3f5f8}section{background:#fff;border:1px solid #dce2ea;border-radius:8px;padding:16px 20px;margin:16px 0}h3{margin:0 0 8px}blockquote{margin:10px 0;padding:8px 14px;border-left:3px solid #7c8cff;background:#f7f8fc}.to{overflow-wrap:anywhere}mark{background:#dfe4ff;padding:0 4px}.s{color:#566274;font-size:14px}.warn{color:#a02c00;font-weight:600}label{display:block;margin:8px 0;font-size:14px}input[name=label],textarea{display:block;width:100%;box-sizing:border-box;font:inherit;padding:6px}textarea{min-height:64px}.yn{display:flex;gap:24px}.yn label{font-size:16px}section.done{opacity:.6}details{margin:14px 0}li{margin:8px 0;overflow-wrap:anywhere}footer{position:fixed;bottom:0;left:0;right:0;background:#0d1321;color:#fff;padding:14px 20px;display:flex;gap:16px;align-items:center;justify-content:center}button{font:inherit;padding:8px 18px}</style>
<h1>UK Data Centre Pipeline, ${o.month}</h1><p>Checked ${o.checked}, for news since ${o.since}. ${o.read} pages read. ${o.proposals.length} proposed changes. Every quote is on the page it links to, word for word. Open the link if you are in any doubt, and say no if you still are.</p>
${o.proposals.map(card).join("") || "<p>Nothing proposed this month. Save the answers anyway to build the edition.</p>"}
<h2>Things only a person can look at</h2><p>The check covers the pages behind the list, ${FEEDS.length} news sites, GOV.UK and the Planning Inspectorate. It does not search council planning registers or the rest of the web. To add something you found, run the check again with <code>--also</code> and its address.</p>
${part("Wording we relied on has gone from the page", n.quotes, (x) => `${e(name(x.key))}, ${a(x.url)}<br>${x.quotes.map(e).join("<br>")}`, "The page has been rewritten. See whether the project has moved on.")}
${part("Source pages that no longer exist", n.gone, (x) => `${x.keys.map((k) => e(name(k))).join(", ") || e(x.title || "")}: ${a(x.url, x.url)}`, "Readers who click these get an error.")}
${part("Pages for you to read: the site asks to be kept from Claude", n.person, (x) => `${x.keys.map((k) => e(name(k))).join(", ")} ${a(x.url, x.url)}<br>${x.what.map(e).join("<br>")}`, "These have new wording. Nothing on them was sent to Claude.")}
${part("Stories read that led to no change", (o.weighed || []).filter((x) => !o.proposals.some((p) => [p, ...p.also].some((q) => q.url === x.url))), (x) => a(x.url, x.title), "Glance down the headlines. One that covers several projects without naming them is easy to miss.")}
${part("National planning system", n.nsip, (x) => `${e(x.name)}, ${e(x.who)}: ${x.was ? `${e(x.was)} to ` : "new, "}${e(x.stage)}<br>${e(x.place)}`, "New or moved on in the Planning Inspectorate's own file.")}
${part("Quiet projects: no news for nine months", n.quiet, (x) => `${a(x.url, x.name)}, ${e(x.place)}: ${e(x.stage)}, last heard of ${e(x.latest || "never")}`, "Worth a look at the council's planning register, a few each month.")}
${part("Pages that would not open", n.unread, (x) => `${x.keys.map((k) => e(name(k))).join(", ") || e(x.title || "")}: ${a(x.url, x.url)}, ${e(x.why)}`, "Not read this month, so they keep their old date.")}
${part("News sites that sent nothing", n.feeds, (x) => `${e(x.host)}: ${e(x.why)}`, "If one is here every month, its address has changed.")}
${part("Turned down by the checks", o.refused, (x) => `${e(x.what)}, ${a(x.url)}: ${e(x.why)}`, "Not on offer above. Listed so you can see what was left out.")}
<footer><span id="left"></span><button id="save">Save the answers</button></footer><script>
const S=[...document.querySelectorAll('section')],K='dcp-${o.month}';const read=()=>Object.fromEntries(S.map(s=>{const r=s.querySelector('input[type=radio]:checked');return[s.dataset.id,{ok:r?r.value==='yes':null,label:s.querySelector('[name=label]').value,line:s.querySelector('[name=line]').value}]}));
try{const o=JSON.parse(localStorage.getItem(K)||'{}');for(const s of S){const x=o[s.dataset.id];if(!x)continue;if(x.ok!==null)s.querySelector('[value='+(x.ok?'yes':'no')+']').checked=true;s.querySelector('[name=label]').value=x.label;s.querySelector('[name=line]').value=x.line}}catch(e){}
const tick=()=>{const d=read(),n=Object.values(d).filter(x=>x.ok===null).length;left.textContent=n?n+' still to answer':'All answered';save.disabled=n>0;S.forEach(s=>s.classList.toggle('done',d[s.dataset.id].ok!==null));try{localStorage.setItem(K,JSON.stringify(d))}catch(e){}};
document.addEventListener('input',tick);tick();save.onclick=()=>{const l=document.createElement('a');l.href=URL.createObjectURL(new Blob([JSON.stringify(read(),null,1)],{type:'application/json'}));l.download='dc-pipeline-${o.month}-answers.json';l.click()};
</script></html>`;
}

// ---- build ----

function build() {
  if (!args[0]) throw new Error("say where the saved answers are: build <decisions.json>");
  const state = J(path.join(HOME, "state.json"));
  const last = J(lastFile);
  const o = J(path.join(DIR, "check.json"));
  const { edition, facts, changed } = P.nextEdition({ last, proposals: o.proposals, decisions: J(args[0]), facts: state.facts, month: MONTH, built: o.checked, read: o.read, reread: new Set(o.reread), names: J(path.join(HOME, "names.json")) });
  const file = path.join(process.env.OUT || "reports", `dc-pipeline-${MONTH}.json`);
  fs.writeFileSync(file, JSON.stringify(edition, null, 1));

  // What was read this time is what next month is compared with.
  for (const [url, marks] of Object.entries(o.marks)) state.pages[url] = { ...state.pages[url], marks, read: o.checked };
  const cited = new Set(Object.values(facts).flat().map((f) => f.url));
  for (const [url, marks] of Object.entries(o.stories)) if (cited.has(url)) state.pages[url] = { type: "html", marks, read: o.checked };
  Object.assign(state, { through: o.checked, facts, nsip: o.nsip || state.nsip });
  fs.writeFileSync(path.join(ROOT, "state.json"), JSON.stringify(state));
  console.log(`${file}: ${edition.rows.length} projects, ${changed} changes\n${edition.summary.map((s) => `  - ${s}`).join("\n")}\nTo put it on the site: node --env-file=<.env> scripts/dc-pipeline.mjs --load ${file.replace(/\\/g, "/")}`);
}

if (command === "check") await check();
else if (command === "build") build();
else throw new Error("say check or build");
