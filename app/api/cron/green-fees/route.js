import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { runAgent } from "@/lib/agents/runtime";
import { isWordPressConfigured } from "@/lib/wordpress";
import { FEES, databaseStore, publishTo, runList } from "@/lib/green-fees";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Room inside maxDuration for the last few sites and readings to finish.
const WORK_MS = 230_000;

/**
 * The Green Fee Tracker, Golf Resort Magazine's monthly list of what UK courses
 * charge a visitor (lib/green-fees.js).
 *
 * Does nothing until "Green Fee Tracker" is switched on in App settings. Then on
 * the first Wednesday of the month each call reads the next courses' websites,
 * and the call that reads the last one checks and publishes the list.
 *
 * ?check=1 does no work. It fails if this month's list is due and not out,
 * which is what gets a person emailed.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const mode = await automationValue("green_fees");
  if (mode === "off") return Response.json({ skipped: "Green Fee Tracker is switched off in App settings" });

  const check = Boolean(new URL(request.url).searchParams.get("check"));
  const deadline = Date.now() + WORK_MS;

  const out = await forEachSite(async ({ site, creds }) => {
    const cfg = FEES[site.slug];
    if (!cfg) return { skipped: "no Green Fee Tracker" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");

    const now = new Date();
    const store = databaseStore(site.id);
    const run = await store.get("run");
    const month = now.toLocaleDateString("en-CA", { timeZone: "Europe/London" }).slice(0, 7);
    const done = run?.month === month && Boolean(run.done);

    if (check) {
      if (cfg.due(now) && !done) throw new Error("this month's Green Fee Tracker did not finish. Last month's list is still on the site.");
      return { done };
    }
    if (!cfg.due(now) || done) return { skipped: done ? "this month's list is out" : "not due" };

    const result = await runAgent(site, "newsletter", "green_fees", `Build ${site.name} Green Fee Tracker`, ({ think, progress }) =>
      runList(site, cfg, store, { think, progress, now, deadline, publish: publishTo(creds.wordpress) })
    );
    if (result.ok === false) throw new Error(result.error);
    return result;
  });

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
