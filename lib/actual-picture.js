// The actual site or the actual person, or no picture at all.
//
// JB's alignment sheet for Data Centre Today, 8 Dec 2026: "Images need to be of
// the exact data centre if used, especially if it's announcements, same with
// CEOs." Most of that title's site announcements had run under Pexels stock:
// lib/subject-image.js looks for a photo of the COMPANY, takes its homepage
// banner when it finds one, and drops to stock when it does not.
//
// A title opts in with the EngineSetting below. For those titles only:
//  - a news story about one particular site (subjectKind "site") is pictured
//    from the pages that report it, and only where there is evidence that the
//    picture shows that site
//  - a site or person story with no such picture is held on "Needs an image",
//    never given stock or a stand-in. That includes trending pieces, which on
//    every other title take a stand-in on their last go.
// Guides and interviews are exempt. Every other title behaves exactly as before.
import Anthropic from "@anthropic-ai/sdk";
import { forSite } from "./prisma";
import { recordUsage } from "./agents/meter";
import { SKIP_HOST, hostOf, fetchText, fetchImage } from "./subject-image";
import { classifySubject, isAboutPerson, pictureForPerson, photosOn } from "./person-image";
import { userAgent } from "./voice.js";

const KEY = "actual_picture_only";
const MODEL = "claude-haiku-4-5";
// The picture check gets the better model: a wrong yes puts another company's
// building on the story, and there are only a few checks a day.
const EYE = "claude-sonnet-5";
const BUDGET_MS = 40000;
const MAX_PAGES = 8;
const MAX_CHECKS = 8;

// A library picture on a news page is a stand-in somebody else chose.
const LIBRARY = /getty|shutterstock|istock|alamy|adobe ?stock|unsplash|pexels|dreamstime|depositphotos|123rf|stock (photo|image)|file (photo|image)/i;

export async function actualPictureOnly(site) {
  const row = await forSite(site.id).engineSetting.findUnique({ where: { key: KEY } });
  return row?.value === "on";
}

/**
 * Does the rule cover this article? Guides have no one subject, and an
 * interview ("case_study") carries its picture on its own WordPress draft.
 */
export const coversType = (type) => type !== "seo_original" && type !== "case_study";

/** The kinds of story that are held rather than given a general picture. */
export const heldKind = (kind) => kind === "person" || kind === "site";

/** What an article's columns already say about its subject, or null. */
export const knownSubject = (a) =>
  a.subjectKind ? { kind: a.subjectKind, name: a.subjectName || "", role: a.subjectRole || "", org: a.subjectOrg || "" } : null;

/** The subject of a story whose sender supplied the picture: no search needed. */
export async function heldSubject(title, body) {
  const s = await classifySubject(title, body);
  return isAboutPerson(title, s) ? s : (await siteSubject(title, body)) || (s?.kind === "person" ? { kind: "none" } : s);
}

async function ask(system, content, model = MODEL) {
  const res = await new Anthropic().messages.create({
    model,
    max_tokens: 400,
    ...(model === MODEL ? {} : { thinking: { type: "disabled" } }),
    system,
    messages: [{ role: "user", content }],
  });
  recordUsage(res.model || model, res.usage);
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return {
    yes: (k) => new RegExp(`"${k}"\\s*:\\s*true`, "i").test(text),
    str: (k) => ((text.match(new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`, "i")) || [])[1] || "").trim(),
  };
}

const plain = (html, n) => String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, n);

/** The one site a story is about, as a subject, or null. */
export async function siteSubject(title, body) {
  const a = await ask(
    `You sort trade news for a picture desk. Is this story chiefly about ONE particular physical facility, campus or development, built or planned: announced, bought, approved, refused, opened, expanded, leased or halted?

Yes: "Digital Realty acquires 65-acre Neuss site", "Hut 8 launches 200MW build", "Belgium halts Google data centre".
No: a company's funding, results, shares or strategy; an investment programme across several sites; a product, partnership or reference design; an appointment; policy, research or a market trend; a story that only mentions a site.

Reply ONLY with JSON: {"site":true|false,"name":"the site or project as a picture researcher would search for it, including the town or region","operator":"who owns or is building it"}. Never invent a name that is not in the text.`,
    `Headline: ${title}\n\nFirst part of the article:\n${plain(body, 1500)}`
  );
  return a.yes("site") ? { kind: "site", name: a.str("name"), role: "", org: a.str("operator") } : null;
}

async function showsSite(title, body, subject, c, image) {
  const a = await ask(
    `You are a picture editor. This title only runs a photograph of a site if it is THAT site. Decide whether this picture shows the named site.

Accept, when the evidence ties it to this site:
- a photograph of a finished building or hall ONLY if the caption, alt text, file name or the text beside it names this site or its town. Being the lead picture of the page is not enough: news sites illustrate one data centre with a library shot of another, often the same company's in another country.
- an artist's impression, plan or aerial view of the plot, if the page is about this site and this operator's project on it.
- a news photograph of this very event, such as the groundbreaking or a protest, if words in the picture or beside it show that is what it is.

Reject: generic server racks, cables, corridors or glowing graphics; anything credited to a picture library or called a file photo; the operator's other sites or head office; portraits, logos, charts; a Google Maps or other map-app screenshot; a picture with a headline or promotional text laid over it; AI-generated pictures; collages and photo illustrations; a different company's project nearby; a finished building when the story says this site is not built yet; a landscape or climate that does not fit the location. If you are unsure, reject.

Separately, "mark" is true if another publication's or a library's name or watermark is burnt into the picture. The operator's own sign is fine.

Reply ONLY with JSON: {"shows":true|false,"mark":true|false,"alt":"plain description under 120 characters","why":"a few words"}`,
    [
      { type: "image", source: { type: "base64", media_type: image.type, data: image.base64 } },
      {
        type: "text",
        text: `Headline: ${title}\nStory: ${plain(body, 500)}\nSite: ${subject.name || "not named"}\nOperator: ${subject.org || "not named"}\n\nPage: ${c.page}\nPage title: ${c.pageTitle || "unknown"}\nLead picture of that page: ${c.lead ? "yes" : "no"}\nFile name: ${image.filename || "unknown"}\nAlt text: ${c.alt || "none"}\nCaption: ${c.caption || "none"}\nText beside it on the page: ${c.beside || "none"}`,
      },
    ],
    EYE
  );
  return { ok: a.yes("shows") && !a.yes("mark"), alt: a.str("alt"), why: a.str("why") };
}

/** A picture's file name without its size, the same for every copy of it. */
function fileStem(url) {
  try {
    return new URL(url).pathname.split("/").pop().replace(/\.(jpe?g|png|webp|avif)$/i, "").replace(/-(\d+x\d+|scaled)$/i, "");
  } catch {
    return url;
  }
}

/**
 * One entry per photograph, carrying every copy's words. A page lists its lead
 * picture twice, once for sharing with no caption. Judged apart, a Nevada site
 * refused on its caption was then passed on its bare copy as the Belgian one.
 */
function mergeCopies(shots) {
  const by = new Map();
  for (const c of shots) {
    const k = fileStem(c.url);
    const m = by.get(k);
    if (!m) by.set(k, { ...c });
    else {
      m.lead = m.lead || c.lead;
      m.alt = m.alt || c.alt;
      m.caption = m.caption || c.caption;
    }
  }
  return [...by.values()];
}

/** The words printed around a picture, for sites that do not use figcaption. */
function besidePicture(html, url) {
  const file = fileStem(url);
  const at = file.length > 5 ? html.lastIndexOf(file) : -1;
  if (at < 0) return "";
  const clean = html.slice(at, at + 2500).replace(/<(script|style)[\s\S]*?(<\/\1>|$)/gi, " ");
  // Starts inside the img tag, so drop the rest of that tag first.
  return plain(clean.slice(clean.indexOf(">") + 1), 350);
}

/**
 * A picture of the site from the pages that report it, or null. The operator's
 * homepage is never used: its banner is some other building.
 */
export async function siteImage(site, { title, body, sourceUrl, subject }) {
  const ua = userAgent(site);
  const deadline = Date.now() + BUDGET_MS;
  const log = (m) => console.log(`[actual-picture] ${site.slug}: ${m}`);
  const own = String(site.domain || "").replace(/^www\./, "");

  // Where the story came from, what it links, then other outlets' reports of it.
  const linked = [...String(body || "").matchAll(/href="(https?:\/\/[^"]+)"/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
  const { findReporting } = await import("./trending");
  const market = site.markets?.[0] || "GB";
  const reports = (await Promise.all([findReporting(title, market), findReporting(`${subject.name} ${subject.org} data centre`, market)]))
    .flat()
    .map((n) => n.url);
  const pages = [];
  for (const u of [sourceUrl, ...linked.slice(0, 3), ...reports]) {
    const h = u && hostOf(u);
    if (!h || SKIP_HOST.test(h) || (own && h.endsWith(own)) || pages.includes(u)) continue;
    if (new URL(u).pathname.length < 2) continue;
    pages.push(u);
  }

  // Words that would tie a file name or caption to this site.
  const words = `${subject.name} ${subject.org}`.toLowerCase().match(/[\p{L}\d]{4,}/gu) || [];
  const named = words.filter((w) => !/^(data|centre|center|centres|centers|campus|site|park|project|group|digital|infrastructure)$/.test(w));

  let checks = 0;
  const seen = new Set();
  for (const page of pages.slice(0, MAX_PAGES)) {
    const html = await fetchText(page, ua).catch(() => null);
    if (!html) { log(`${hostOf(page)}: page not readable`); continue; }
    const pageTitle = plain((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1], 160);
    const shots = mergeCopies(photosOn(html, page))
      .map((c) => ({ ...c, hits: named.filter((w) => `${c.url} ${c.alt} ${c.caption}`.toLowerCase().includes(w)).length }))
      .filter((c) => (c.lead || c.hits) && !LIBRARY.test(`${c.url} ${c.alt} ${c.caption}`))
      .sort((a, b) => Number(b.lead) - Number(a.lead) || b.hits - a.hits);
    for (const c of shots.slice(0, 4)) {
      if (checks >= MAX_CHECKS || Date.now() > deadline) return null;
      if (seen.has(fileStem(c.url))) continue;
      seen.add(fileStem(c.url));
      const image = await fetchImage(c.url, ua).catch((e) => ({ reject: e.message }));
      if (image.reject) { log(`${hostOf(page)}: ${image.reject}`); continue; }
      checks++;
      const v = await showsSite(title, body, subject, { ...c, pageTitle, beside: besidePicture(html, c.url) }, image).catch(() => ({ ok: false, why: "check failed" }));
      log(`${hostOf(page)}: ${v.ok ? "ACCEPTED" : "rejected"}, ${v.why}`);
      if (v.ok) return { url: c.url, alt: v.alt || subject.name, credit: `Image: ${hostOf(page)}`, source: `site:${hostOf(page)}` };
    }
  }
  return null;
}

/**
 * The picture for one news story on an opted-in title.
 * Returns { subject, image, hold }. With neither an image nor a hold, the story
 * has no single site or person and the caller carries on as usual.
 *
 * `subject` is what the article already knows. Only "person" and "site" are
 * taken as read: rows classified before the rule say "company" or "none".
 */
export async function actualPicture(site, { title, body, sourceUrl, subject = null, upload = null }) {
  let s = subject;
  if (s?.kind !== "site") {
    const got = await pictureForPerson(site, { title, body, sourceUrl, subject: s, upload });
    if (got.personStory) return { subject: got.subject, image: got.image, hold: !got.image };
    const place = await siteSubject(title, body);
    // A trend piece that quotes someone is not a person story, and must not
    // sit on the Needs an image list as one.
    if (!place) return { subject: got.subject?.kind === "person" ? { kind: "none" } : got.subject, image: null, hold: false };
    s = place;
  }
  const image = await siteImage(site, { title, body, sourceUrl, subject: s }).catch(() => null);
  return { subject: s, image, hold: !image };
}
