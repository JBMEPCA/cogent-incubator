import { auth } from "@/lib/auth";
import { canEdit } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { getPicks, NEWSLETTERS, savePicks, upcomingSend } from "@/lib/newsletter-picks";

export const dynamic = "force-dynamic";

/**
 * Save the ticked stories for one title's next Monday or Thursday issue.
 * Body: { slug, kind, date, ids, was }. `was` is what the browser last saw
 * saved, so two people on the same issue cannot silently undo each other.
 */
export async function POST(request) {
  const session = await auth();
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (!(await canEdit())) return Response.json({ error: "This account is read-only." }, { status: 403 });

  const { slug, kind, date, ids, was } = (await request.json().catch(() => null)) ?? {};
  const isIds = (v) => Array.isArray(v) && v.every((id) => /^\d{1,12}$/.test(id));
  if (!slug || !Object.hasOwn(NEWSLETTERS, kind ?? "") || !isIds(ids) || !isIds(was) || new Set(ids).size !== ids.length) {
    return Response.json({ error: "Those picks could not be read." }, { status: 400 });
  }
  const { slots } = NEWSLETTERS[kind];
  if (ids.length > slots) return Response.json({ error: `This eNewsletter holds ${slots} stories.` }, { status: 400 });
  if (date !== upcomingSend(kind)) {
    return Response.json({ error: "This issue has closed. Reload for the next one." }, { status: 409 });
  }

  const site = await prisma.site.findUnique({ where: { slug }, select: { id: true, newsletterEnabled: true } });
  if (!site?.newsletterEnabled) return Response.json({ error: "No eNewsletter for this title." }, { status: 404 });

  const current = (await getPicks(site.id, kind, date)).join();
  // Equal to what is being saved means an earlier try landed and its reply was lost.
  if (current !== was.join() && current !== ids.join()) {
    return Response.json({ error: "Someone else has changed this issue. Reload to see their picks." }, { status: 409 });
  }
  await savePicks(site.id, kind, date, ids);
  return Response.json({ ids });
}
