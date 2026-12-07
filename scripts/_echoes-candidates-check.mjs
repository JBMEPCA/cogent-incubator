/**
 * Would the desk now take the right pictures out of Sarah Abicht's email?
 * Read-only: no uploads, no writes, no model calls.
 *
 * Her email of 4 Dec 2026 carried a Word file with the pictures embedded, the
 * van photograph, a 47,852-byte chart and Michael Higginbottom's portrait.
 * What the live desk made of it: the van three times, Michael twice, no
 * chart. What it should be: three distinct pictures, the chart among them.
 *
 * Run: node --import ./scripts/node-resolve-hook.mjs --env-file=.env scripts/_echoes-candidates-check.mjs
 */
import { PrismaClient } from "@prisma/client";
import { siteCredentials } from "../lib/site.js";
import { getGoogleAccessToken } from "../lib/google.js";
import { candidateImages, readMessage, readDocx } from "../lib/press-intake.js";

const MSG = "1a2403c1a8d6305c";
const prisma = new PrismaClient();
const site = await prisma.site.findUnique({ where: { slug: "fleet-magazine" } });
const { creds } = await siteCredentials(site.id);
const token = await getGoogleAccessToken(["https://www.googleapis.com/auth/gmail.readonly"], creds.outreach.fromEmail.toLowerCase());
const G = (p) => fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${p}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());

const msg = readMessage(await G(`messages/${MSG}?format=full`));
console.log(`her email: ${msg.images.length} image part(s), ${msg.pdfs.length} document(s)`);

// The pictures inside the Word file, which is where the desk gets its "extra".
const docImages = [];
for (const p of msg.pdfs) {
  const a = await G(`messages/${MSG}/attachments/${p.body.attachmentId}`);
  const buf = Buffer.from(String(a.data).replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!/wordprocessingml/.test(p.mimeType || "")) continue;
  const d = readDocx(buf);
  console.log(`${p.filename}: ${d.images.length} picture(s) embedded`);
  docImages.push(...d.images);
}

const candidates = await candidateImages(token, msg, docImages);
console.log(`\nkept ${candidates.length}:`);
for (const c of candidates) console.log(`  ${String(c.filename).padEnd(34)} ${c.width}x${c.height} ${(c.data.length / 1024).toFixed(0)}KB from ${c.from}`);
await prisma.$disconnect();
