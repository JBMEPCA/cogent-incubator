import { cronGuard, forEachSite } from "@/lib/cron";
import { automationValue } from "@/lib/automations";
import { runAgent } from "@/lib/agents/runtime";
import { isWordPressConfigured } from "@/lib/wordpress";
import { engineCanRun, getSiteContext } from "@/lib/site";
import { GUESTS, LEADS, collect, databaseStore, mepcaToken, publishTo, publishToMepca, runIssue, ukIso } from "@/lib/contract-leads";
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
 * MEPCA has a list and no row in the Site table, so it runs beside the others as
 * a guest of FM Weekly (GUESTS). On its own day it goes first, to get the time.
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

  const isDay = (cfg, now) => now.toLocaleDateString("en-GB", { weekday: "short", timeZone: "Europe/London" }) === cfg.day;

  /** One title's turn. `site` holds the saved work and the log, `name` is whose list it is. */
  async function turn({ site, name, cfg, store, publish, send }) {
    const now = new Date();
    const today = isDay(cfg, now);
    const run = await store.get("run");
    const done = run?.issue === ukIso(now) && Boolean(run.done);

    if (check) {
      if (today && !done) throw new Error(`this week's ${name} contract list did not finish. Last week's is still on the site.`);
      return { done };
    }
    if (!today) return collect(cfg, store, { now, deadline });
    if (done) return { skipped: "this week's list is done" };

    const result = await runAgent(site, "newsletter", "contract_list", `Build the ${name} contract list`, async ({ think, progress }) => {
      const r = await runIssue({ ...site, name }, cfg, store, { think, progress, now, deadline, publish, send });
      return name === site.name ? r : { ...r, summary: `${name}: ${r.summary}` };
    });
    if (result.ok === false) throw new Error(result.error);
    return result;
  }

  /** The guests, in the shape forEachSite answers in. One failing stops nobody else. */
  async function guests() {
    const results = [];
    for (const [slug, guest] of Object.entries(GUESTS)) {
      try {
        const home = await getSiteContext(guest.home);
        if (!home) throw new Error(`${guest.home}, which keeps the ${guest.name} list, was not found`);
        const can = engineCanRun(home.site);
        if (!can.ok) {
          results.push({ site: slug, ok: true, skipped: can.why });
          continue;
        }
        // Said before a week's list is written, not after.
        mepcaToken();
        const value = await turn({
          site: home.site,
          name: guest.name,
          cfg: LEADS[slug],
          store: databaseStore(home.site.id, slug),
          publish: publishToMepca,
          send: async () => ({ note: "Not emailed: MEPCA's readers are not on a list this app can mail." }),
        });
        results.push({ site: slug, ok: true, ...value });
      } catch (err) {
        results.push({ site: slug, ok: false, error: err?.message?.slice(0, 300) });
      }
    }
    return results;
  }

  const guestFirst = Object.keys(GUESTS).some((slug) => isDay(LEADS[slug], new Date()));
  const early = guestFirst ? await guests() : [];
  const out = await forEachSite(async ({ site, creds }) => {
    const cfg = LEADS[site.slug];
    if (!cfg) return { skipped: "no contract list" };
    if (!isWordPressConfigured(creds.wordpress)) throw new Error("no WordPress login for this title");
    return turn({
      site,
      name: site.name,
      cfg,
      store: databaseStore(site.id),
      publish: publishTo(creds.wordpress),
      send: (r) => (mode === "send" ? sendLeadsEmail(site, cfg, r, creds.mailchimp) : { note: "Not emailed: set to publish only." }),
    });
  });
  const guestResults = guestFirst ? early : await guests();
  out.results.push(...guestResults);
  out.sites += guestResults.length;
  out.ran += guestResults.filter((r) => r.ok).length;
  out.failed += guestResults.filter((r) => !r.ok).length;

  return Response.json(out, { status: out.failed ? 500 : 200 });
}
