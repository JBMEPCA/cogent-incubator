import Anthropic from "@anthropic-ai/sdk";
import { runInterviewSweep, draftInterviewArticle } from "@/lib/interviews";
import { siteCredentials } from "@/lib/site";
import { forSite } from "@/lib/prisma";
import { siteUrl, houseStyle } from "@/lib/voice";
import { publishToWordPress } from "@/lib/wordpress";
import { cronGuard, forEachSite } from "@/lib/cron";
import { runInboxLabels, titleAddresses } from "@/lib/inbox-labels";

export const dynamic = "force-dynamic";
// 300, not 60: the sweep runs every title in turn and then labels the hub
// inbox, and with fifteen titles it hit 60s on every run (17 Dec 2026), so the
// labels, which come last, never happened.
export const maxDuration = 300;

// No new title starts after this. Cloudflare stops waiting at about 100s and
// its worker then emails JB that this step failed, so the usual run should end
// before that with the labelling (20s at most) still to come. The 300 is for a
// title that is part-way through drafting. activeSites() starts from a
// different title each hour, so the ones left over lead a later run.
const SWEEP_MS = 60_000;

/**
 * The interview franchise, once an hour.
 *
 * Until now nothing watched this queue at all: a row sat on "asked" whether the
 * person had ignored us or written back the same afternoon, and the first three
 * replies were only found because somebody went looking by hand. Two of those
 * three came from an address we had never written to, one after a shared inbox
 * forwarded it internally and one from the subject's PR agency, so the sweep
 * reads by subject rather than by sender.
 *
 * It sends nothing that is not a templated mail to someone who already opted
 * in, and it never publishes.
 */
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;

  const anthropic = process.env.ANTHROPIC_API_KEY
    ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
    : null;
  if (!anthropic) return Response.json({ error: "ANTHROPIC_API_KEY is not set" }, { status: 500 });

  // Read once, not per title: every title's mailbox address, so each sweep can
  // ignore the four that are not its own. All five forward into Smart SME's
  // mailbox now, so without this SME reads every title's interview replies.
  let fleetAddresses = [];
  try {
    fleetAddresses = [...(await titleAddresses()).keys()];
  } catch {
    fleetAddresses = [];
  }

  const startedAt = Date.now();
  try {
    const sweep = await forEachSite(async ({ site }) => {
        if (Date.now() - startedAt > SWEEP_MS) return { skipped: "out of time this hour" };
        const { creds } = await siteCredentials(site.id);
        const db = forSite(site.id);
        return runInterviewSweep(site, {
          db,
          creds,
          anthropic,
          siteUrl: siteUrl(site),
          foreignAddresses: fleetAddresses,
          // Drafting is injected rather than imported inside the sweep, so the
          // sweep stays testable without a WordPress account and a model key.
          draft: creds?.wordpress
            ? (target, ctx) =>
                draftInterviewArticle(site, target, {
                  db,
                  anthropic,
                  wp: creds.wordpress,
                  franchise: ctx.franchise,
                  siteUrl: siteUrl(site),
                  houseStyle: houseStyle(site),
                  publish: publishToWordPress,
                  makeArticle: (data) => db.article.create({ data }),
                })
            : null,
        });
    });

    // The hub inbox rides along here rather than on a cron trigger of its own.
    // It is mail work on an hourly route that already exists, and adding a
    // trigger would mean a wrangler deploy, which has previous for wiping the
    // worker's dashboard-set variables and taking the whole fleet's ticks with
    // it. Fleet-wide, so it runs once after the per-title loop, not inside it.
    //
    // Isolated deliberately: labelling is a convenience for JB, the interview
    // sweep is the franchise. A Gmail hiccup must not turn a good sweep into a
    // 500 that Cloudflare records as a failed tick.
    let inbox;
    try {
      inbox = await runInboxLabels();
    } catch (e) {
      inbox = { available: false, reason: e.message?.slice(0, 200) };
    }

    // One line in the logs, so whether the labels ran is not a guess.
    const notReached = sweep.results.filter((x) => x.skipped === "out of time this hour").length;
    console.log(
      `interviews: ${sweep.sites - notReached}/${sweep.sites} titles, ${sweep.failed} failed, ` +
        `inbox ${inbox.available ? `${inbox.messages} messages${inbox.truncated ? " (cut short)" : ""}` : `skipped: ${inbox.reason}`}, ` +
        `${Math.round((Date.now() - startedAt) / 1000)}s`
    );
    return Response.json({ ...sweep, inbox });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
