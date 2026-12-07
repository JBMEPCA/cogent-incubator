// Research one recovery guide by hand: npx tsx scripts/_recovery-guide.mjs <slug>
import "./_env.mjs";
const { prisma, forSite } = await import("../lib/prisma.js");
const { researchGuide, commissioningHeld } = await import("../lib/recovery.js");
const site = await prisma.site.findUnique({ where: { slug: process.argv[2] } });
console.log("ordinary commissions held:", await commissioningHeld(site));
const t = Date.now(), r = await researchGuide(site);
console.log(Math.round((Date.now() - t) / 1000) + "s", r);
if (r.articleId) console.log(await forSite(site.id).article.findUnique({ where: { id: r.articleId }, select: { title: true, category: true, keywords: true, brief: true } }));
process.exit(0);
