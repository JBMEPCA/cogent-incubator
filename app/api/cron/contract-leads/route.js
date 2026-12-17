import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { runAgent } from "@/lib/agents/runtime";
import { isWordPressConfigured } from "@/lib/wordpress";
import { LEADS, collect, databaseStore, publishTo, runIssue, ukIso } from "@/lib/contract-leads";
import { sendLeadsEmail } from "@/lib/contract-leads-email";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Room inside maxDuration for the last model call or page to finish.
const WORK_MS = 235_000;

/**
 * The weekly contract list, for each title that has one (lib/contract-leads.js).
 *
 * Does nothing until "Contract list" is switched on in App settings. Then every
 * call reads new notices, and on the title's day it also writes, checks,
 * publishes and emails, picking up wherever the last call ran out of time.
 *
 * ?check=1 does no work. It fails if today's list is not finished, which is
 *   what gets a person emailed.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const mode = await automationValue("contract_leads");
  if (mode === "off") return Response.json({ skipped: "contract list is switched off in App settings" });

  const check = Boolean(new URL(request.url).searchParams.get("check"));
  const deadline = Date.now() + WORK_MS;

  const out = await forEachSite(async ({ site, creds }) => {
    const cfg = LEADS[site.slug];
    if (!cfg) return { skipped: "no contract list" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");

    const now = new Date();
    const store = databaseStore(site.id);
    const today = now.toLocaleDateString("en-GB", { weekday: "short", timeZone: "Europe/London" }) === cfg.day;
    const run = await store.get("run");
    const done = run?.issue === ukIso(now) && Boolean(run.done);

    if (check) {
      if (today && !done) throw new Error("this week's contract list did not finish. Last week's is still on the site.");
      return { done };
    }
    if (!today) return collect(cfg, store, { now, deadline });
    if (done) return { skipped: "this week's list is done" };

    const result = await runAgent(site, "newsletter", "contract_list", `Build the ${site.name} contract list`, ({ think, progress }) =>
      runIssue(site, cfg, store, {
        think,
        progress,
        now,
        deadline,
        publish: publishTo(creds.wordpress),
        send: (r) => (mode === "send" ? sendLeadsEmail(site, cfg, r, creds.mailchimp) : { note: "Not emailed: set to publish only." }),
      })
    );
    if (result.ok === false) throw new Error(result.error);
    return result;
  });

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
