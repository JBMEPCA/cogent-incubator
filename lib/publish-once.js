// One article, one WordPress post, however many runs try to publish it.
//
// Found 8 Dec 2026, when stories were turning up twice (and once three times)
// under slugs ending -2 and -3. Two ways it happened, both confirmed from the
// post times and the publish-due log:
//
//  1. Cut off. The run was stopped after WordPress had the post and before the
//     Article row said so, so the next run saw an unpublished article and
//     posted it again. Five stories, 19 Nov to 2 Dec.
//  2. Overlap. Two or three runs read the same due article at the same moment
//     and each posted it. Three stories on 1 and 2 Dec.
//
// So: a claim, which lets one run at a time touch an article, and a draft
// first. The post is created as a WordPress draft, its id is written to the
// Article, and only then does it go live. A run that dies before the id is
// saved leaves a draft no reader can see; one that dies after leaves an id, and
// the next run finishes that post instead of making another.
import { publishToWordPress, updatePost, postPayload, postState } from "./wordpress";

// Longer than the longest function that can publish (300s), so a claim is only
// ever taken over from a run that is certainly dead.
export const CLAIM_MS = 6 * 60_000;
const claimKey = (articleId) => `publish-claim:${articleId}`;

/**
 * Take the claim on an article. Returns a release function, or null when
 * another run holds it.
 *
 * An EngineSetting row, because (siteId, key) is its primary key: the database
 * lets exactly one of any number of simultaneous inserts through, and it needs
 * no migration.
 */
export async function claimArticle(db, articleId, now = Date.now()) {
  const key = claimKey(articleId);
  // Unique per holder, so a late release cannot drop somebody else's claim.
  const value = `${new Date(now).toISOString()}|${Math.random().toString(36).slice(2)}`;
  const release = () => db.engineSetting.deleteMany({ where: { key, value } }).catch(() => null);
  try {
    await db.engineSetting.create({ data: { key, value } });
    return release;
  } catch (e) {
    if (e?.code !== "P2002") throw e;
  }
  const held = await db.engineSetting.findFirst({ where: { key } });
  if (!held) return null; // released this instant; the next run has it
  if (now - Date.parse(held.value.split("|")[0]) < CLAIM_MS) return null;
  // Conditional on the old value, so only one of two takeovers can win.
  const took = await db.engineSetting.updateMany({ where: { key, value: held.value }, data: { value } });
  return took.count === 1 ? release : null;
}

/**
 * Publish an article, or finish publishing it.
 *
 * `fields` is what publishToWordPress takes, with the status the post should
 * END on ("publish", or "future" with dateGmt). `record` is extra Article data
 * saved with the published status. `keepCopy` publishes an existing draft as it
 * stands in WordPress, for interviews, whose drafts are edited there by hand.
 *
 * Returns { id, link, reused }, or { busy: true } when another run is on it, or
 * { already: true } when the row is already published.
 */
export async function publishOnce(wp, db, articleId, fields, { record = {}, keepCopy = false } = {}) {
  const release = await claimArticle(db, articleId);
  if (!release) return { busy: true };
  try {
    // Read inside the claim: the caller's copy may predate the run before us.
    const row = await db.article.findUnique({ where: { id: articleId }, select: { status: true, wpPostId: true } });
    if (!row) throw new Error("article no longer exists");
    if (row.status === "published") return { already: true, id: row.wpPostId };

    const existing = row.wpPostId ? await postState(wp, row.wpPostId) : null;
    let post = existing;
    if (!existing) {
      const draft = await publishToWordPress(wp, { ...fields, status: "draft", dateGmt: undefined });
      await db.article.update({ where: { id: articleId }, data: { wpPostId: draft.id } });
      post = await updatePost(wp, draft.id, goLive(fields));
    } else if (!["publish", "future"].includes(existing.status)) {
      // Our own draft from a run that died, or a post somebody took down. The
      // copy may have been repaired since, so it is sent again in full.
      post = await updatePost(wp, existing.id, keepCopy ? goLive(fields) : await postPayload(fields));
    }
    await db.article.update({
      where: { id: articleId },
      data: { status: "published", publishedAt: new Date(), ...record, wpPostId: post.id },
    });
    return { id: post.id, link: post.link, reused: Boolean(existing) };
  } finally {
    await release();
  }
}

const goLive = ({ status = "publish", dateGmt }) => ({
  status,
  ...(dateGmt ? { date_gmt: dateGmt.replace(/(\.\d{3})?Z$/, "") } : {}),
});
