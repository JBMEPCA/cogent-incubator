import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { isWordPressConfigured } from "@/lib/wordpress";
import { LEAGUE, databaseStore, overdue, publishTo, runLeague } from "@/lib/airport-league";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * The UK Airport League Table, Airport Business Magazine's monthly ranking
 * (lib/airport-league.js).
 *
 * Does nothing until "Airport league table" is switched on in App settings.
 * Then each call looks once a day for a month the CAA has newly published, and
 * when both its airport data and its punctuality file are out it builds,
 * checks and publishes the table. A month that fails its checks is not
 * published; the last one stays up.
 *
 * ?check=1 does no work. It fails if a month is out at the CAA but not on the
 * site, or has waited three weeks for its punctuality file, which is what gets
 * a person emailed.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const mode = await automationValue("airport_league");
  if (mode === "off") return Response.json({ skipped: "Airport league table is switched off in App settings" });

  const check = Boolean(new URL(request.url).searchParams.get("check"));

  const out = await forEachSite(async ({ site, creds }) => {
    const cfg = LEAGUE[site.slug];
    if (!cfg) return { skipped: "no league table" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");

    const store = databaseStore(site.id);
    if (check) {
      const late = overdue(await store.get("run"));
      if (late) throw new Error(`the airport league table is not up to date: ${late}. The last table is still on the site.`);
      return { late: false };
    }
    return runLeague(site, cfg, store, { publish: publishTo(creds.wordpress) });
  });

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
