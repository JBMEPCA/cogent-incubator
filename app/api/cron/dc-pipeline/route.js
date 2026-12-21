import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { runAgent } from "@/lib/agents/runtime";
import { isWordPressConfigured } from "@/lib/wordpress";
import { PIPELINES, databaseStore, latestMonth, publishTo, runList } from "@/lib/dc-pipeline-auto";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Room inside maxDuration for the last few pages and readings to finish.
const WORK_MS = 240_000;

/**
 * The UK Data Centre Pipeline, Data Centre Today's monthly list of data centre
 * projects (lib/dc-pipeline-auto.js).
 *
 * Does nothing until "UK Data Centre Pipeline" is switched on in App settings.
 * Then on the last Monday of the month each call reads and weighs the next
 * pages, and the call that finishes checks and publishes the new edition.
 *
 * ?check=1 does no work. It fails if this month's edition is due and not out,
 * which is what gets a person emailed.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const mode = await automationValue("dc_pipeline");
  if (mode === "off") return Response.json({ skipped: "UK Data Centre Pipeline is switched off in App settings" });

  const check = Boolean(new URL(request.url).searchParams.get("check"));
  const deadline = Date.now() + WORK_MS;

  const out = await forEachSite(async ({ site, creds }) => {
    const cfg = PIPELINES[site.slug];
    if (!cfg) return { skipped: "no UK Data Centre Pipeline" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");

    const now = new Date();
    const store = databaseStore(site.id);
    const month = now.toLocaleDateString("en-CA", { timeZone: "Europe/London" }).slice(0, 7);
    const done = (await latestMonth(cfg, store)) >= month;

    if (check) {
      if (cfg.due(now) && !done) {
        const run = await store.get("run");
        throw new Error(`this month's UK Data Centre Pipeline did not go up${run?.month === month && run.held ? `: ${run.held}` : ""}. Last month's list is still on the site.`);
      }
      return { done };
    }
    if (!cfg.due(now) || done) return { skipped: done ? "this month's list is out" : "not due" };

    const result = await runAgent(site, "newsletter", "dc_pipeline", `Update the ${site.name} UK Data Centre Pipeline`, ({ think, progress }) =>
      runList(site, cfg, store, { think, progress, now, deadline, publish: publishTo(creds.wordpress) })
    );
    if (result.ok === false) throw new Error(result.error);
    return result;
  });

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
