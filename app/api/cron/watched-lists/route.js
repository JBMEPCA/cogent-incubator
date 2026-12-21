import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { runAgent } from "@/lib/agents/runtime";
import { isWordPressConfigured } from "@/lib/wordpress";
import { databaseStore, publishTo, runList } from "@/lib/watched-list";
import { GYM } from "@/lib/gym-fees";
import { RETAIL } from "@/lib/retail-pay";
import { SENIOR } from "@/lib/village-tracker";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Room inside maxDuration for the last few sites and readings to finish.
const WORK_MS = 240_000;
const LISTS = { gym_fees: GYM, retail_pay: RETAIL, village_tracker: SENIOR };

/**
 * The monthly trackers that share one method (lib/watched-list.js): gym fees,
 * retail pay and retirement villages. ?list= says which.
 *
 * Does nothing until that tracker is switched on in App settings. Then on its
 * day each call does as much as time allows and the next carries on; the call
 * that finishes publishes the list.
 *
 * ?check=1 does no work. It fails if this month's list is due and not out,
 * which is what gets a person emailed.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const params = new URL(request.url).searchParams;
  const key = params.get("list");
  const cfg = Object.hasOwn(LISTS, key || "") ? LISTS[key] : null;
  if (!cfg) return Response.json({ error: "no such list" }, { status: 400 });
  if ((await automationValue(key)) !== "publish") return Response.json({ skipped: `${cfg.name} is switched off in App settings` });

  const check = Boolean(params.get("check"));
  const deadline = Date.now() + WORK_MS;

  const out = await forEachSite(async ({ site, creds }) => {
    if (site.slug !== cfg.slug) return { skipped: "not its title" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");

    const now = new Date();
    const store = databaseStore(site.id, key);
    const run = await store.get("run");
    const mine = run?.month === now.toLocaleDateString("en-CA", { timeZone: "Europe/London" }).slice(0, 7) ? run : null;
    const done = Boolean(mine?.done);

    if (check) {
      if (cfg.due(now) && !done) throw new Error(`this month's ${cfg.name} did not go up${mine?.held ? `: ${mine.held}` : ""}. Last month's list is still on the site.`);
      return { done };
    }
    if (!cfg.due(now) || done) return { skipped: done ? "this month's list is out" : "not due" };

    const result = await runAgent(site, "newsletter", key, `Build the ${site.name} ${cfg.name}`, ({ think, progress }) =>
      runList(site, cfg, store, { think, progress, now, deadline, publish: publishTo(creds.wordpress, cfg.path) })
    );
    if (result.ok === false) throw new Error(result.error);
    return result;
  });

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
