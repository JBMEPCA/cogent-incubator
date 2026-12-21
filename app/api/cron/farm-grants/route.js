import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { isWordPressConfigured } from "@/lib/wordpress";
import { GRANTS, databaseStore, publishTo, runGrants, toReport } from "@/lib/farm-grants";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

/**
 * The Farm Grants Tracker, Smart Farming News's weekly list of open farm grants
 * (lib/farm-grants.js).
 *
 * Does nothing until "Farm grants tracker" is switched on in App settings. Then
 * the first call of the week reads the official pages, checks the list and
 * publishes it; later calls that week cost one database read. A list that fails
 * its checks is not published, and the next hour tries again.
 *
 * ?check=1 does no work. It fails if this week's list is not up, or if a scheme
 * was left out or a new one has appeared on an official list, which is what
 * gets a person emailed.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const mode = await automationValue("farm_grants");
  if (mode === "off") return Response.json({ skipped: "Farm grants tracker is switched off in App settings" });

  const check = Boolean(new URL(request.url).searchParams.get("check"));

  const out = await forEachSite(async ({ site, creds }) => {
    const cfg = GRANTS[site.slug];
    if (!cfg) return { skipped: "no grants tracker" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");

    const store = databaseStore(site.id);
    if (check) {
      const problem = toReport(await store.get("run"));
      if (problem) throw new Error(problem);
      return { ok: true };
    }
    return runGrants(cfg, store, { publish: publishTo(creds.wordpress) });
  });

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
