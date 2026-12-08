/**
 * Asserts that one article can only ever become one live WordPress post.
 *
 * No network and no database: WordPress and the two tables are stand-ins held
 * in memory. Each case is a way stories really were published twice in
 * November and December 2026 (see lib/publish-once.js).
 *
 * Run: node --import ./scripts/_register.mjs scripts/test-publish-once.mjs
 */
import { publishOnce, CLAIM_MS } from "../lib/publish-once.js";

let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) console.log(`      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
};

const wp = { url: "https://wp.test", username: "u", appPassword: "p" };
const fields = { title: "One story", body: "<p>Copy</p>", status: "publish", seoTitle: null };
const tick = () => new Promise((r) => setTimeout(r, 2));
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

function world(article = {}) {
  const posts = new Map();
  const settings = new Map();
  const row = { id: "a1", status: "approved", wpPostId: null, ...article };
  const w = { posts, settings, row, failStateWith: null, dieOnArticleUpdate: 0 };
  globalThis.fetch = async (url, opts = {}) => {
    await tick();
    const id = Number(new URL(url).pathname.match(/\/posts\/(\d+)$/)?.[1]) || null;
    if (opts.method !== "POST") {
      if (w.failStateWith) return new Response("busy", { status: w.failStateWith });
      return posts.has(id) ? json(posts.get(id)) : json({ code: "rest_post_invalid_id" }, 404);
    }
    const data = JSON.parse(opts.body);
    const post = { ...(id ? posts.get(id) : { id: 100 + posts.size }), ...data };
    post.link = `https://wp.test/?p=${post.id}`;
    posts.set(post.id, post);
    return json(post);
  };
  w.db = {
    article: {
      findUnique: async () => (await tick(), { ...row }),
      update: async ({ data }) => {
        await tick();
        // The function being killed: the write never lands.
        if (w.dieOnArticleUpdate && --w.dieOnArticleUpdate === 0) throw new Error("killed");
        Object.assign(row, data);
      },
    },
    engineSetting: {
      create: async ({ data }) => {
        if (settings.has(data.key)) throw Object.assign(new Error("unique"), { code: "P2002" });
        settings.set(data.key, data.value);
        await tick();
      },
      findFirst: async ({ where }) => (settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null),
      updateMany: async ({ where, data }) => {
        if (settings.get(where.key) !== where.value) return { count: 0 };
        settings.set(where.key, data.value);
        return { count: 1 };
      },
      deleteMany: async ({ where }) => {
        if (settings.get(where.key) === where.value) settings.delete(where.key);
      },
    },
  };
  w.run = (f = fields, o) => publishOnce(wp, w.db, "a1", f, o);
  w.live = () => [...posts.values()].filter((p) => p.status === "publish").length;
  return w;
}

{
  const w = world();
  const r = await w.run();
  check("an ordinary publish makes one live post", [w.live(), w.posts.size, w.row.status, w.row.wpPostId === r.id, w.settings.size], [1, 1, "published", true, 0]);
}
{
  // Retail, 2 Dec 2026, 15:13: three runs, three posts.
  const w = world();
  const r = await Promise.all([w.run(), w.run(), w.run()]);
  check("three runs at once make one post", [w.live(), w.posts.size, r.filter((x) => x.busy).length], [1, 1, 2]);
}
{
  // Barbering, 2 Dec 2026: live at 07:36, never recorded, live again at 07:41.
  const w = world();
  w.dieOnArticleUpdate = 2;
  await w.run().catch(() => null);
  check("killed after going live: the row still says unpublished", [w.live(), w.row.status], [1, "approved"]);
  const r = await w.run();
  check("and the retry reuses that post", [w.live(), w.posts.size, w.row.status, r.reused], [1, 1, "published", true]);
}
{
  const w = world();
  w.dieOnArticleUpdate = 1;
  await w.run().catch(() => null);
  check("killed before the id is saved: nothing is live", w.live(), 0);
  await w.run();
  check("and the retry leaves exactly one live post", [w.live(), w.row.status], [1, "published"]);
}
{
  const w = world({ wpPostId: 50 });
  w.posts.set(50, { id: 50, status: "draft", content: "old" });
  await w.run();
  check("a leftover draft is finished with the current copy", [w.posts.size, w.posts.get(50).status, w.posts.get(50).content], [1, "publish", "<p>Copy</p>"]);
}
{
  const w = world({ wpPostId: 50 });
  w.posts.set(50, { id: 50, status: "draft", content: "edited by hand" });
  await w.run(fields, { keepCopy: true });
  check("an interview draft keeps its hand-edited copy", [w.posts.get(50).status, w.posts.get(50).content], ["publish", "edited by hand"]);
}
{
  const w = world({ wpPostId: 50 });
  await w.run();
  check("a deleted post is replaced", [w.live(), w.row.wpPostId !== 50], [1, true]);
}
{
  const w = world({ wpPostId: 50 });
  w.failStateWith = 503;
  const err = await w.run().catch((e) => e.message);
  check("WordPress not answering never makes another post", [w.posts.size, /check failed/.test(err), w.row.status], [0, true, "approved"]);
}
{
  const w = world();
  const key = "publish-claim:a1";
  w.settings.set(key, `${new Date(Date.now() - 60_000).toISOString()}|x`);
  check("a fresh claim is respected", (await w.run()).busy, true);
  w.settings.set(key, `${new Date(Date.now() - CLAIM_MS - 1000).toISOString()}|x`);
  await w.run();
  check("a dead run's claim is taken over", [w.live(), w.settings.size], [1, 0]);
}
{
  const w = world();
  await w.run({ ...fields, status: "future", dateGmt: "2026-12-20T09:00:00.000Z" }, { record: { publishedAt: "later" } });
  const p = [...w.posts.values()][0];
  check("an embargoed release is scheduled, not live", [p.status, p.date_gmt, w.row.publishedAt], ["future", "2026-12-20T09:00:00", "later"]);
}

console.log(failed ? `\n${failed} failed` : "\nAll passed");
process.exit(failed ? 1 : 0);
