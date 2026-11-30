/**
 * Does the late-pictures lane find what it should? Read-only, no writes.
 *
 * It replays the discovery half of latePictures() against Tyler Claxton's
 * thread of 29 Nov 2026, which is the case the lane exists for: thread ->
 * earlier FeedItems -> the published article -> whether its lead is ours or
 * theirs. Then it runs the real candidateImages() over his nine attachments,
 * which is the half that decides which pictures the piece would get.
 *
 * Run: node --import ./scripts/node-resolve-hook.mjs --env-file=.env scripts/_late-pictures-check.mjs
 */
import { PrismaClient } from "@prisma/client";
import { siteCredentials } from "../lib/site.js";
import { forSite } from "../lib/prisma.js";
import { getGoogleAccessToken } from "../lib/google.js";
import { candidateImages, readMessage } from "../lib/press-intake.js";

const THREAD = "1a20611eb0234a49";
const PHOTO_MSG = "1a227d6fabb9f95e";
const LATE_PICTURE_DAYS = 14;

const prisma = new PrismaClient();
const site = await prisma.site.findUnique({ where: { slug: "fleet-magazine" } });
const db = forSite(site.id);
const { creds } = await siteCredentials(site.id);
const token = await getGoogleAccessToken(["https://www.googleapis.com/auth/gmail.readonly"], creds.outreach.fromEmail.toLowerCase());
const G = (p) => fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${p}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());

const thread = await G(`threads/${THREAD}?format=minimal`);
const links = (thread.messages || []).map((m) => `gmail:${m.id}`).filter((l) => l !== `gmail:${PHOTO_MSG}`);
console.log(`thread carries ${links.length} other message(s)`);

const earlier = await db.feedItem.findMany({
  where: { link: { in: links } },
  select: {
    link: true,
    brand: { select: { name: true } },
    articles: {
      where: { status: "published", wpPostId: { not: null }, publishedAt: { gte: new Date(Date.now() - LATE_PICTURE_DAYS * 86400000) } },
      select: { id: true, title: true, wpPostId: true, imageSource: true, publishedAt: true, body: true },
      orderBy: { publishedAt: "desc" },
      take: 1,
    },
  },
});
console.log(`feed items in the thread: ${earlier.length}`);
for (const f of earlier) console.log(`  ${f.link} brand=${f.brand?.name} articles=${f.articles.length}`);

const found = earlier.flatMap((f) => f.articles.map((a) => ({ a, brand: f.brand?.name || null }))).sort((x, y) => y.a.publishedAt - x.a.publishedAt)[0];
if (!found) {
  console.log("NO published article behind this thread: the lane would do nothing");
  await prisma.$disconnect();
  process.exit(0);
}
console.log(`\nfound: post ${found.a.wpPostId} "${found.a.title}" (brand ${found.brand})`);
console.log(`lead source: ${found.a.imageSource}`);
console.log(`would swap the lead: ${!/^(press|supplied|comment):/i.test(String(found.a.imageSource || ""))}  (false is right now it is fixed by hand; it read "pexels:69813438" at 15:05 on 29 Nov)`);
console.log(`piece already has strips: ${/cogent-gallery/.test(found.a.body || "")}`);

const msg = readMessage(await G(`messages/${PHOTO_MSG}?format=full`));
console.log(`\nhis email carries ${msg.images.length} image part(s). The real candidateImages() keeps:`);
const candidates = await candidateImages(token, msg);
for (const c of candidates) console.log(`  ${String(c.filename).padEnd(16)} ${c.width}x${c.height} ${(c.data.length / 1024 / 1024).toFixed(2)}MB from ${c.from}`);
console.log(`\n${candidates.length} candidate(s): one becomes the lead, the rest a strip of three.`);
await prisma.$disconnect();
