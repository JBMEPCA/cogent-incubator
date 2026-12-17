import Anthropic from "@anthropic-ai/sdk";
import { runInterviewSweep, draftInterviewArticle } from "@/lib/interviews";
import { siteCredentials } from "@/lib/site";
import { forSite } from "@/lib/prisma";
import { siteUrl, houseStyle } from "@/lib/voice";
import { publishToWordPress } from "@/lib/wordpress";
import { cronGuard, forEachSite } from "@/lib/cron";
import { runInboxLabels, titleAddresses } from "@/lib/inbox-labels";

export const dynamic = "force-dynamic";
// 300 because one interview write-up can take two minutes (17 Dec 2026).
export const maxDuration = 300;

// No new title starts after this. Cloudflare stops waiting at about 100s and
// its worker then emails JB that this step failed, so the usual run should end
// before that. The 300 is for a title that is part-way through drafting.
// activeSites() starts from a different title each hour, so the ones left over
// lead a later run.
const SWEEP_MS = 60_000;
// The hub inbox labels run alongside the sweep, on their own clock.
const LABELS_MS = 60_000;

const secs = (since) => `${((Date.now() - since) / 1000).toFixed(1)}s`;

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
  // One write-up per run. Each takes up to two minutes, and on 17 Dec 2026
  // three of them left time for six titles out of fifteen.
  let draftTried = false;

  // The hub inbox rides along here rather than on a cron trigger of its own.
  // It is mail work on an hourly route that already exists, and adding a
  // trigger would mean a wrangler deploy, which has previous for wiping the
  // worker's dashboard-set variables and taking the whole fleet's ticks with
  // it. Fleet-wide, so it runs once, not inside the per-title loop.
  //
  // Started BEFORE the sweep and not waited for. It used to come last, and the
  // sweep timed out on every run for days, so the labels never happened
  // (17 Dec 2026). It logs its own result for the same reason: the response at
  // the bottom is never reached on a run that is cut off. It cannot reject, so
  // a Gmail hiccup does not turn a good sweep into a 500.
  const labelling = runInboxLabels({ budgetMs: LABELS_MS })
    .catch((e) => ({ available: false, reason: e.message?.slice(0, 200) }))
    .then((inbox) => {
      console.log(
        `interviews: inbox ${inbox.available ? `labelled, ${inbox.messages} messages${inbox.truncated ? " (cut short)" : ""}, needs reply ${JSON.stringify(inbox.needsReply)}` : `skipped: ${inbox.reason}`}, ${secs(startedAt)}`
      );
      return inbox;
    });

  try {
    const sweep = await forEachSite(async ({ site }) => {
        if (Date.now() - startedAt > SWEEP_MS) return { skipped: "out of time this hour" };
        // Start as well as finish, so a run that is cut off names its culprit.
        const titleStart = Date.now();
        console.log(`interviews: ${site.slug} started at ${secs(startedAt)}`);
        try {
        const { creds } = await siteCredentials(site.id);
        const db = forSite(site.id);
        return await runInterviewSweep(site, {
          db,
          creds,
          anthropic,
          siteUrl: siteUrl(site),
          foreignAddresses: fleetAddresses,
          // Drafting is injected rather than imported inside the sweep, so the
          // sweep stays testable without a WordPress account and a model key.
          draft: creds?.wordpress
            ? async (target, ctx) => {
                if (draftTried) return { drafted: false, deferred: true };
                draftTried = true;
                console.log(`interviews: ${site.slug} drafting ${target.company} at ${secs(startedAt)}`);
                return draftInterviewArticle(site, target, {
                  db,
                  anthropic,
                  wp: creds.wordpress,
                  franchise: ctx.franchise,
                  siteUrl: siteUrl(site),
                  houseStyle: houseStyle(site),
                  publish: publishToWordPress,
                  makeArticle: (data) => db.article.create({ data }),
                });
              }
            : null,
        });
        } finally {
          console.log(`interviews: ${site.slug} finished in ${secs(titleStart)}`);
        }
    });

    const inbox = await labelling;

    const notReached = sweep.results.filter((x) => x.skipped === "out of time this hour").length;
    console.log(`interviews: ${sweep.sites - notReached}/${sweep.sites} titles, ${sweep.failed} failed, ${secs(startedAt)}`);
    return Response.json({ ...sweep, inbox });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
