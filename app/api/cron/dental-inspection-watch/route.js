import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { runAgent } from "@/lib/agents/runtime";
import { isWordPressConfigured } from "@/lib/wordpress";
import { WATCH, collect, databaseStore, publishTo, runIssue } from "@/lib/dental-inspection-watch";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Room inside maxDuration for the last page or model call to finish.
const WORK_MS = 235_000;

/**
 * Dental Inspection Watch, Dental Business News's monthly digest of CQC dental
 * reports (lib/dental-inspection-watch.js).
 *
 * Does nothing until "Dental Inspection Watch" is switched on in App settings.
 * Then each call reads newly published reports, and on the first Monday of the
 * month it also builds, checks and publishes the edition, carrying on from
 * wherever the last call ran out of time.
 *
 * ?check=1 does no work. It fails if this month's edition is due and not out,
 * which is what gets a person emailed.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const mode = await automationValue("dental_inspection_watch");
  if (mode === "off") return Response.json({ skipped: "Dental Inspection Watch is switched off in App settings" });

  const check = Boolean(new URL(request.url).searchParams.get("check"));
  const deadline = Date.now() + WORK_MS;

  const out = await forEachSite(async ({ site, creds }) => {
    const cfg = WATCH[site.slug];
    if (!cfg) return { skipped: "no Dental Inspection Watch" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");

    const now = new Date();
    const store = databaseStore(site.id);
    const run = await store.get("run");
    const month = now.toLocaleDateString("en-CA", { timeZone: "Europe/London" }).slice(0, 7);
    const done = run?.month === month && Boolean(run.done);

    if (check) {
      if (cfg.due(now) && !done) throw new Error("this month's Dental Inspection Watch did not finish. Last month's is still on the site.");
      return { done };
    }
    if (!cfg.due(now) || done) return collect(store, { now, deadline });

    const result = await runAgent(site, "newsletter", "dental_inspection_watch", `Build ${site.name} Inspection Watch`, ({ think, progress }) =>
      runIssue(site, cfg, store, { think, progress, now, deadline, publish: publishTo(creds.wordpress) })
    );
    if (result.ok === false) throw new Error(result.error);
    return result;
  });

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
