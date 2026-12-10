import {
  verifyProspects,
  runDrip,
  prospectStats,
  isDripConfigured,
  isDripEnabled,
  getWeeklyTarget,
  importedThisWeek,
  countImportable,
  getListCap,
  audienceMemberCount,
  reconcileImported,
} from "@/lib/prospects";
import { cronGuard, forEachSite } from "@/lib/cron";
import { forSite } from "@/lib/prisma";
import { lastIssueHealth } from "@/lib/newsletter";

export const dynamic = "force-dynamic";

/**
 * Five titles, each uploading up to a thousand members in two Mailchimp calls,
 * inside ONE invocation. At 60s this route could not finish the fleet: on
 * 8 September it completed Airport's 609 and the clock ran out before it
 * reached the four titles behind it, which is the real reason three lists had
 * not grown since August. 300s is what the agent routes already run to.
 *
 * Cloudflare stops waiting at about 100s and reports 524 while the work carries
 * on and finishes, so this path is named in the worker's LONG_RUNNING list.
 */
export const maxDuration = 300;

/**
 * Two jobs behind one route, because they run on different clocks. Both fan out
 * across the fleet — each title has its own prospect list and its own audience.
 *
 *   ?mode=verify   retired, checks the next slice against MillionVerifier
 *   ?mode=import   Tuesday and Friday, pushes contacts into Mailchimp up to
 *                  each title's weekly allowance
 *   ?mode=stats    read-only, safe to hit by hand
 *
 * ?site=<slug> narrows any mode to one title, which is how a single title gets
 * re-run by hand without giving the other four an unplanned extra import.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") ?? "stats";
  if (!["stats", "verify", "import", "due", "reconcile"].includes(mode)) {
    return Response.json({ error: `unknown mode "${mode}"` }, { status: 400 });
  }

  // Which titles have something to do, so the worker can call this once per
  // title instead of asking one invocation to do the fleet. Deliberately cheap:
  // a few counts and settings each, plus the light Mailchimp reads below, so it
  // answers in seconds and the worker can afford it before every import sweep.
  //
  // LONGEST-WAITING FIRST. The worker takes only the first two slugs of this
  // list per tick, and in practice only the first finishes before it runs out
  // of time, so the ORDER here decides who grows. It used to be activeSites'
  // order, rotated by the UTC hour. With 15 titles and imports only on the
  // 09:00-15:00 ticks, the rotation could only ever start at title 9-14 or 0:
  // from 4 to 8 December 2026 Airport, Gym, Nursery, Senior Lifestyle, Dental
  // and Farming (titles 4-9) had their allowance, a queue and a healthy last
  // issue, and got nothing, while the same six titles took every slot.
  //
  // Ordering by the last import shares the slots fairly at any fleet size: a
  // title that has just imported drops to the back, a title that never has
  // (null) goes first.
  //
  // Which means a title that cannot import must NOT be listed: its last import
  // never moves, so it would climb to the front and spend the first slot of
  // every tick on "at list cap" or "previous issue unhealthy". runDrip makes
  // both checks again; these are here only to keep such a title out of line.
  // One cached reports call and one member count per capped title, so still
  // cheap enough to run before every sweep.
  if (mode === "due") {
    const due = [];
    await forEachSite(async ({ site, creds }) => {
      if (!isDripConfigured(creds.mailchimp)) return { due: false };
      const [target, used, queue, last] = await Promise.all([
        getWeeklyTarget(site.id),
        importedThisWeek(site.id),
        countImportable(site.id),
        forSite(site.id).newsletterProspect.aggregate({ _max: { importedAt: true } }),
      ]);
      const remaining = Math.max(0, target - used);
      const lastImport = last._max.importedAt;
      if (!(remaining > 0 && queue > 0)) return { remaining, queue };
      const audienceId = creds.mailchimp.audienceId;
      const cap = await getListCap(site.id);
      if (cap != null) {
        const members = await audienceMemberCount(audienceId);
        if (members == null || members >= cap) return { atCap: true, members, cap };
      }
      const health = await lastIssueHealth(audienceId);
      if (!health.ok) return { unhealthy: health.reasons };
      due.push({ slug: site.slug, lastImport });
      return { remaining, queue };
    });
    due.sort((a, b) => (a.lastImport?.getTime() ?? 0) - (b.lastImport?.getTime() ?? 0));
    return Response.json({
      due: due.map((d) => d.slug),
      waiting: due.map((d) => ({ slug: d.slug, lastImport: d.lastImport })),
    });
  }

  const only = url.searchParams.get("site");
  const limit = Number(url.searchParams.get("limit")) || undefined;
  const size = Number(url.searchParams.get("size")) || undefined;
  const force = url.searchParams.get("force") === "1";

  try {
    const out = await forEachSite(async ({ site, creds }) => {
      if (only && site.slug !== only) return { notThisTitle: true };
      if (mode === "stats") return { stats: await prospectStats(site.id) };

      if (!isDripConfigured(creds.mailchimp)) {
        return {
          skipped: "drip needs MAILCHIMP_API_KEY and an audience id",
          stats: await prospectStats(site.id),
        };
      }

      // The repair, runnable from here because the machine that holds the
      // script can be blocked by Mailchimp while this route is not. Read-only
      // unless ?write=1, so it is safe to hit and look at first.
      if (mode === "reconcile") {
        return await reconcileImported(site, { mailchimp: creds.mailchimp, write: url.searchParams.get("write") === "1" });
      }

      // Retired 10 September 2026, not deleted: a bare call still works if
      // anyone ever tops the credits up, but nothing schedules it and the
      // import no longer waits on it.
      if (mode === "verify") {
        if (!isDripEnabled()) return { skipped: "DRIP_ENABLED=false" };
        return { ...(await verifyProspects(site, limit)), stats: await prospectStats(site.id) };
      }

      // Once, after the work. Calling it before as well doubled the query count
      // on a route whose whole problem was running out of time.
      return {
        ...(await runDrip(site, { mailchimp: creds.mailchimp, size, force })),
        stats: await prospectStats(site.id),
      };
    });

    if (only) {
      const hit = out.results.filter((r) => !r.notThisTitle);
      // A slug that matches nothing would otherwise read as five clean skips,
      // which is exactly what a successful run of a quiet title looks like.
      if (!hit.length) {
        return Response.json({ error: `no active title with slug "${only}"` }, { status: 404 });
      }
      return Response.json({ sites: hit.length, ran: hit.filter((r) => r.ok).length, results: hit });
    }
    return Response.json(out);
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
