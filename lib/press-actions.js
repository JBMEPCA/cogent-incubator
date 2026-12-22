"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { auth } from "./auth";
import { requireEditor } from "./permissions";
import { prisma, fleetRead } from "./prisma";
import { beginPush, runPush } from "./press-intake";
import { logAction } from "./press-log";

// What the Press Releases page can change.
//
// Fleet-wide, so nothing is bound to a site: the release itself says which
// title it belongs to. requireEditor is the boundary — a viewer who found the
// action id cannot publish to ten magazines with it. Rescue is narrower still:
// only the people named in press_rescuers (JB and Lucas by default).
//
// The long actions ANSWER IMMEDIATELY and do the work afterwards. Writing a
// release takes fifty to ninety seconds, and the first version simply returned
// when it was done: JB's first two pushes both ran correctly — one published to
// Gym Business News, one held again on a factual fault the gate was right about
// — and neither answer ever reached the browser, which sat on "Writing it
// up..." indefinitely. A request held open that long behind the auth proxy is
// not something to build on, so the outcome now goes to the database and the
// page reads it back. after() keeps the work running once the response is sent.

const WORKING = "Working on it now. It takes a minute or two, and this page will update itself when it lands.";

async function who() {
  const session = await auth();
  return session?.user?.username || session?.user?.name || "someone";
}

/** Usernames allowed to rescue, from the press_rescuers setting. */
async function rescuers() {
  const row = await prisma.globalSetting.findUnique({ where: { key: "press_rescuers" } }).catch(() => null);
  const v = String(row?.value || "jb,lucas");
  return new Set(v.split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export async function canRescue() {
  const session = await auth();
  const name = String(session?.user?.username || "").toLowerCase();
  return !!name && (await rescuers()).has(name);
}

/** A row key from the page: a FeedItem id, or "pe:<PressEmail id>". */
function parseKey(key) {
  const k = String(key || "");
  return k.startsWith("pe:") ? { pressEmailId: k.slice(3) } : { feedItemId: k };
}

function startInBackground(start, force, opts) {
  after(async () => {
    try {
      await runPush(start, force === true, opts);
    } catch (e) {
      // runPush closes its own run on every path it can reach. This is the one
      // it cannot: it is here so a crash is a log line rather than silence.
      console.error(`[press] push ${start.key} died: ${e?.message || e}`);
    }
  });
}

/**
 * Push a HELD release on (the existing button). useActionState-shaped: { ok, message }.
 *
 * Everything that can be refused is refused before returning — no such row,
 * already published, no WordPress, already being written — because those are
 * answers a person can act on. Once it is accepted, the row itself reports.
 */
export async function pushPressRelease(key, force, _prev, _formData) {
  await requireEditor();
  if (!key) return { ok: false, message: "No release given." };
  const actor = await who();

  let start;
  try {
    start = await beginPush(parseKey(key));
  } catch (e) {
    return { ok: false, message: `It failed outright: ${e.message?.slice(0, 300) || e}` };
  }
  if (start.error) return { ok: false, message: start.error };
  startInBackground(start, force, { override: true, actor, note: force ? "embargo checked by hand" : "pushed on from held" });
  revalidatePath("/press");
  return { ok: true, working: true, message: WORKING };
}

/**
 * Rescue a REJECTED release: overrule the desk, with a one-line reason that is
 * kept against the row, the person, and the time. The reason is what will
 * teach the sorter later (docs/pr-pipeline-spec.md, B7).
 */
export async function rescuePressRelease(key, _prev, formData) {
  await requireEditor();
  if (!(await canRescue())) return { ok: false, message: "Only JB and Lucas can rescue a release." };
  const note = String(formData?.get("note") || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (note.length < 4) return { ok: false, message: "Say in a line why it should run." };
  const actor = await who();

  let start;
  try {
    start = await beginPush(parseKey(key));
  } catch (e) {
    return { ok: false, message: `It failed outright: ${e.message?.slice(0, 300) || e}` };
  }
  if (start.error) return { ok: false, message: start.error };
  if (start.pressEmailId) {
    await logAction(start.pressEmailId, { kind: "rescue", actor, note, patch: { rescued: true } });
  }
  startInBackground(start, false, { override: true, actor, note: `rescued: ${note}` });
  revalidatePath("/press");
  return { ok: true, working: true, message: WORKING };
}

/**
 * Move a release to another title and run it through that title's desk, as
 * if it had arrived there. It can come back rejected for the new title too,
 * and then be rescued like any other.
 */
export async function reassignPressRelease(key, _prev, formData) {
  await requireEditor();
  const to = String(formData?.get("to") || "").trim();
  if (!to) return { ok: false, message: "Pick the title to move it to." };
  const actor = await who();
  const target = await prisma.site.findUnique({ where: { slug: to }, select: { id: true, name: true, slug: true } });
  if (!target) return { ok: false, message: "That title does not exist." };

  let start;
  try {
    start = await beginPush({ ...parseKey(key), targetSlug: target.slug });
  } catch (e) {
    return { ok: false, message: `It failed outright: ${e.message?.slice(0, 300) || e}` };
  }
  if (start.error) return { ok: false, message: start.error };
  if (start.homeSlug === target.slug) {
    // Nothing to move. Close the lock beginPush opened.
    const { forSite } = await import("./prisma");
    await forSite(target.id).agentRun.update({
      where: { id: start.runId },
      data: { ok: true, endedAt: new Date(), summary: "Press desk: reassign to the same title, nothing done" },
    });
    return { ok: false, message: `It is already routed to ${target.name}.` };
  }
  if (start.pressEmailId) {
    const from = await prisma.pressEmail.findUnique({ where: { id: start.pressEmailId }, select: { siteId: true } });
    await logAction(start.pressEmailId, {
      kind: "reassign",
      actor,
      note: `to ${target.name}`,
      data: { fromSiteId: from?.siteId || null, toSiteId: target.id },
      patch: { siteId: target.id, stage: "received", reasonCode: null, reasonDetail: null, holdCode: null, feedItemId: null },
    });
  }
  startInBackground(start, false, { override: false, actor, note: `reassigned to ${target.name}` });
  revalidatePath("/press");
  return { ok: true, working: true, message: `Moved to ${target.name}. ${WORKING}` };
}

/**
 * Change our own parts of a middle-ground piece: headline, standfirst, why it
 * matters, label, meta description. The sender's release is never edited here.
 * The post is rebuilt from its parts and, when it is already on the site,
 * updated there.
 */
export async function editPressPiece(articleId, _prev, formData) {
  await requireEditor();
  const actor = await who();
  const found = await fleetRead().article.findFirst({
    where: { id: String(articleId || "") },
    include: { site: true, sourceItem: { include: { brand: true } } },
  });
  if (!found) return { ok: false, message: "That piece is no longer in the database." };
  if (!found.middleGround) return { ok: false, message: "Only middle-ground press pieces can be edited here." };

  const { stripEmDashes } = await import("./drafting");
  const clean = (k, max) => stripEmDashes(String(formData.get(k) || "").replace(/\s+/g, " ").trim()).slice(0, max);
  const patch = {
    title: clean("title", 120) || found.title,
    standfirst: clean("standfirst", 500) || found.standfirst,
    whyItMatters: clean("whyItMatters", 1200) || found.whyItMatters,
    metaDesc: clean("metaDesc", 170) || found.metaDesc,
    prLabel: formData.get("prLabel") === "industry_news" ? "industry_news" : "press_release",
  };
  if (/["“”]/.test([patch.title, patch.standfirst, patch.whyItMatters].join(" "))) {
    return { ok: false, message: "Leave quotation marks out of our parts: quotes belong to the release." };
  }
  const changed = Object.keys(patch).filter((k) => (patch[k] || "") !== (found[k] || ""));
  if (!changed.length) return { ok: true, message: "Nothing changed." };

  // Our parts are swapped in place, inside their markers, so the sender's
  // text and the photo strips added at publish time are never touched.
  const { replaceParts } = await import("./press-middle");
  const company = found.sourceItem?.brand?.name?.startsWith("Press desk (") ? null : found.sourceItem?.brand?.name || null;
  const parts = {
    label: patch.prLabel,
    standfirst: patch.standfirst,
    whyItMatters: patch.whyItMatters,
    company,
    companyWebsite: found.sourceUrl || found.sourceItem?.brand?.website || null,
  };
  const stored = replaceParts(found.body, parts);

  let live = "";
  if (found.wpPostId) {
    const { getSiteContext } = await import("./site");
    const ctx = await getSiteContext(found.site.slug);
    const { updatePost, fetchPost } = await import("./wordpress");
    try {
      const post = await fetchPost(ctx.creds.wordpress, found.wpPostId, { edit: true });
      const raw = post?.content?.raw;
      if (!raw) return { ok: false, message: "Could not read the live post back from the site, so nothing was changed." };
      const onSite = replaceParts(raw, parts);
      if (onSite.missing.length) {
        return {
          ok: false,
          message: `The live post has been edited by hand in WordPress (${onSite.missing.join(", ")} not found), so it was not changed. Edit it there.`,
        };
      }
      const { seoTitleFor } = await import("./seo-title");
      await updatePost(ctx.creds.wordpress, found.wpPostId, {
        title: patch.title,
        content: onSite.html,
        excerpt: patch.metaDesc,
        meta: { _yoast_wpseo_metadesc: patch.metaDesc, _yoast_wpseo_title: await seoTitleFor(patch.title) },
      });
      live = " The post on the site is updated.";
    } catch (e) {
      return { ok: false, message: `The site refused the update, so nothing was saved: ${e.message?.slice(0, 200)}` };
    }
  }

  const { forSite } = await import("./prisma");
  await forSite(found.siteId).article.update({ where: { id: found.id }, data: { ...patch, body: stored.html } });

  const logged = found.sourceItemId ? await prisma.pressEmail.findUnique({ where: { feedItemId: found.sourceItemId } }) : null;
  if (logged) await logAction(logged.id, { kind: "edit", actor, note: `changed ${changed.join(", ")}`, patch: { label: patch.prLabel } });

  revalidatePath("/press");
  return { ok: true, message: `Saved.${live}` };
}
