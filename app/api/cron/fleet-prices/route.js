import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { runAgent } from "@/lib/agents/runtime";
import { isWordPressConfigured } from "@/lib/wordpress";
import { PRICES, collect, databaseStore, publishTo, runIssue } from "@/lib/fleet-prices";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Room inside maxDuration for the last model call or page to finish.
const WORK_MS = 235_000;

/**
 * "What fleets are really paying", The Fleet Magazine's monthly price list
 * (lib/fleet-prices.js).
 *
 * Does nothing until "Fleet prices" is switched on in App settings. Then each
 * evening call reads the contracts signed since, and on the first Monday of the
 * month it also picks, proves and publishes the list, carrying on from wherever
 * the last call ran out of time.
 *
 * ?check=1 does no work. It fails if this month's list is due and not up,
 * which is what gets a person emailed.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const mode = await automationValue("fleet_prices");
  if (mode === "off") return Response.json({ skipped: "Fleet prices is switched off in App settings" });

  const check = Boolean(new URL(request.url).searchParams.get("check"));
  const deadline = Date.now() + WORK_MS;

  const out = await forEachSite(async ({ site, creds }) => {
    const cfg = PRICES[site.slug];
    if (!cfg) return { skipped: "no price list" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");

    const now = new Date();
    const store = databaseStore(site.id);
    const run = await store.get("run");
    const month = now.toLocaleDateString("en-CA", { timeZone: "Europe/London" }).slice(0, 7);
    const done = run?.month === month && Boolean(run.done);

    if (check) {
      if (cfg.due(now) && !done) throw new Error("this month's Fleet price list did not go up. Last month's is still on the site.");
      return { done };
    }
    if (!cfg.due(now) || done) return collect(cfg, store, { now, deadline });

    const result = await runAgent(site, "newsletter", "fleet_prices", `Build the ${site.name} price list`, ({ think, progress }) =>
      runIssue(site, cfg, store, { think, progress, now, deadline, publish: publishTo(creds.wordpress) })
    );
    if (result.ok === false) throw new Error(result.error);
    if (result.held) throw new Error(result.summary);
    return result;
  });

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
