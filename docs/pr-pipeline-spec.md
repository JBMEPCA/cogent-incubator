# PR pipeline: middle-ground treatment and PR tab upgrade

Status: **draft for JB's approval**. Nothing has been built yet.
Written 22 Dec 2026.

---

## 0. What exists today

### Where things live (this is not the repo the brief assumed)

| Thing | Where | Titles |
|---|---|---|
| Inbound PR email intake ("the press desk") | `cogent-incubator`: `lib/press-intake.js` (2,600 lines), cron `app/api/cron/press/route.js` | The 15 fleet titles: Smart SME, Fleet, Golf, Barbering, Airports, Gym, Nursery, Farming, Retirement, Dental, FM, Data Centre, Stadium, Retail, Travel |
| **Editorial › PR tab** | `cogent-incubator`: `app/press/page.jsx`, reads via `lib/press-desk.js`, one action in `lib/press-actions.js`, button `app/components/PressPush.jsx`. Sits in `FLEET_EDITORIAL_TABS` beside Interviews, eNewsletters and Needs an image | All 15 fleet titles |
| Manual "PR Uploader" (drop in a doc, get a WordPress draft) | `staff-layouts-app` (this repo): `app/pr-uploader/`, `lib/pr-uploader/`, a sub-tab of each magazine in the legacy dashboard | The 5 legacy titles: MEPCA, Hotel, Bar, TGM, Care Home. No email intake at all |

So the PR tab and the email intake are both in **`cogent-incubator`**. This repo only has
the manual uploader for the legacy titles. That is the first thing for JB to confirm (Q1).

### How the press desk works now

1. **Trigger.** A Cloudflare cron hits `/api/cron/press` every 5 minutes, around the clock.
2. **Pick-up.** For each title it searches that title's Gmail mailbox for messages labelled
   `Topics/Press` (a Gmail filter applies the label), not older than 72 hours and without
   a `Press/*` or `Pitch/*` state label. It takes up to 16 per tick. A second pass reads
   `jb@` mail for pitches only.
3. **Claim.** It writes one `FeedItem` per email (`link = gmail:<message id>`, unique per
   title). **This is the first time anything is stored.** Mail that is never labelled
   `Topics/Press`, is older than 72 hours, or is a hub copy addressed to another title is
   never recorded anywhere. The PR tab says so in its footnote.
4. **Filter and reject.** In this order, each a `skip()` that sets the FeedItem to
   `dismissed` with a free-text `[skipped: ...]` line in its `summary`:
   too little text / unreadable attachment, the same subject already handled on any title
   in the last 7 days, sorter (Haiku) verdict: not a release, off-topic (relevance < 5),
   no news and not useful, guide too far off-topic or not useful enough, comment with
   advertising intent, already covered on this title (Haiku compares against the last 14
   days of headlines about the same company).
5. **Side lanes.** Pitches get an automatic "please send it" reply and wait for the piece.
   Spokesperson comments are folded into a comment roundup. Practical "guides" are
   written as our own guide.
6. **Write.** Survivors are **fully rewritten** by Sonnet (decided 21 Sep 2026: "a rewrite
   is the only version worth publishing"). Code then proves every quote is the sender's own
   words and every number is in the release, and the Opus QA gate runs.
7. **Hold.** Unclear embargo, QA failure after two repairs, or a missing picture sets the
   FeedItem to `shortlisted` and the Gmail label `Press/Needs review`.
8. **Publish.** Straight to WordPress with **no human gate** (JB, 21 and 25 Sep 2026). A
   clear embargo becomes a WordPress scheduled post.
9. **Reply.** A "you're live" email to the sender, currently in `draft` mode (written to
   Drafts, not sent).

### What the PR tab shows now

- Totals for 7/30/90 days: received, published, scheduled, held, not used, cost.
- Per-title pills with received/published/not-used counts, and a title filter.
- Filters: Everything, Used, Held, Pitches, Not used.
- One row per release: received time, title, subject, sender, company, outcome, the desk's
  free-text reason, photo source, cost, and a link to the live post.
- A push button ("Use it anyway" / "Push it live" / "Embargo checked, publish now")
  that overrules selection but not the quote and figure checks.

### Gaps against the brief

| Brief asks for | Today |
|---|---|
| Log every email on arrival, before filtering | First record is after the Gmail label, age and hub filters |
| Stages Received → Parsed → Triaged → Rejected / Pitch-Lead / Queued → Published / Rescued | Derived on the fly from `FeedItem.status` + `Article.status`; four real states |
| Fixed reason codes | Free text inside `FeedItem.summary` |
| Rescue records who and why | Push exists, records neither |
| Filter by reason | No |
| Reassign to another title | No. The routing is simply which mailbox it arrived in |
| Sender's body text kept as written | Body is fully rewritten |
| Label "Press release" / "Industry news" | None |
| Editor can check or edit our added parts | No; everything publishes unattended |

---

## A. Middle-ground treatment (every published PR, every title)

### What a published PR looks like

```
[Label]        Press release            (or: Industry news)
[Headline]     ours
[Standfirst]   ours, 1 to 2 sentences
[Image]        the sender's photo, as now
[Why it matters for <Title> readers]   ours, 60 to 110 words, 1 or 2 internal links
[Body]         the sender's release, words unchanged
[Related on <Title>]   2 or 3 internal links to related articles on the same site
[Source line]  "This press release was issued by <Company>." + company link (existing backlink rule)
[Yoast]        our meta description and focus keyphrase
```

### Rules for each part

- **Headline.** Written for the title's reader, under 70 characters, never the release's
  own subject line or headline. The SEO title follows it.
- **Meta description.** 140 to 155 characters, ours, not the release's first sentence.
- **Standfirst.** One or two sentences in the title's voice. Must not repeat the release's
  opening sentence.
- **Why it matters.** A short paragraph aimed at this title's reader (Fleet: fleet managers;
  Dental: practice owners; and so on, from each title's existing brief). It may only use
  facts that are in the release. No quotes. Every number must appear in the release (the
  existing code check, run on our text only).
- **Body.** The sender's words, unchanged. Mechanical clean-up only:
  - remove PR furniture: "ENDS", "Notes to editors", media contact blocks, phone numbers,
    "for immediate release", embargo lines, tracking and unsubscribe links;
  - keep the sender's own subheads and paragraphs, turn them into proper HTML;
  - keep the "About <Company>" boilerplate at the end;
  - replace em dashes with commas or en dashes (house rule: no em dashes in published
    content). This changes punctuation, not words. See Q5.
- **Internal links.** Only to articles on the same site. They go in our own text (why it
  matters, related list), not into the sender's words. Candidates come from the site's own
  search, as the uploader already does.
- **Label.** "Press release" when a company is announcing its own news. "Industry news"
  when the sender is a trade body, regulator, charity or public body. The sorter already
  names the organisation, so it decides this too. Shown as a kicker line at the top of the
  post content (no theme change, no logo or brand colour touched) and added as a WordPress
  tag so it can be filtered on the site later.

### Which lanes get it

- **Releases (the main lane): yes.** This replaces the full Sonnet rewrite.
- **Guides, comment roundups, pitched pieces: unchanged.** A guide is written as our own
  piece, a roundup is our own piece built from quotes, a pitched piece is published under
  the sender's byline. None of those is a press release. See Q4.

### Checking and editing

The headline, meta description, standfirst, why-it-matters paragraph and label are stored
as separate fields on the article (not only in the WordPress HTML), so the PR tab can show
them and an editor can change any of them. Saving re-renders and updates the WordPress post.
Whether a person sees them **before** or **after** they go live is Q2.

### QA and cost

*As built (22 Dec).* The Opus gate is not run on middle-ground pieces: it exists to catch a
rewrite that drifted from the release, and the release is no longer rewritten. Instead:

- **Code checks on our text** (headline, standfirst, why it matters, meta): no quotation
  marks, every figure must appear in the release (the existing `pressFaults` figure check),
  headline 25 to 90 characters, standfirst at least 12 words, why-it-matters at least 40.
- **A Haiku support check** reads the release and only our ~200 words and lists anything we
  said that the release does not support. Any item fails the attempt.
- **One retry** with the faults fed back. A second failure holds the piece with the reason
  on the PR tab, exactly as a failed gate does today.
- **The sender text is checked in code to be the sender's own words**: only the blocks the
  model picked are printed, from the email itself, with tracking parameters stripped, em
  dashes turned to commas, signatures and anything after the sign-off dropped, and notes to
  editors dropped except an "About ..." section.
- An email with no release in it (a story pitch, a covering note) comes back as "no press
  release in this email to run as written" rather than being forced into the template.

Measured cost on real releases: see Testing below.

### Legacy titles (MEPCA, Hotel, Bar, TGM, Care Home)

They have no email intake. Their PRs go through the manual uploader in this repo, which
currently restructures the article with Claude. To cover "all titles", the uploader gets the
same treatment: body kept, our headline, meta, standfirst, why-it-matters, related links and
label added. Existing title rules stay (MEPCA category links and guaranteed company backlink;
Care Home's empty category box and one pull quote).

*As built (22 Dec), in `staff-layouts-app`:* a `middleGround` flag in
`lib/pr-uploader/editorial-style.js` (on for every title), our parts asked for in the same
Opus call that formats the release (`lib/pr-uploader/article.js`), and wrapped around the
formatted body by `lib/pr-uploader/middle-ground.js` both in the review preview and in the
draft the create route posts. The review screen gains Label, Our standfirst (also the
excerpt) and Why it matters boxes, plus warnings when our text has quotation marks, a dash
or a figure not in the release. Hotel and Bar headlines stay in capitals. Drafts only, as
today: an editor still publishes in WordPress.

---

## B. PR tab improvements (in `cogent-incubator`)

### B1. Log on arrival

A new first step in each tick, before every filter: list **every** message delivered to that
title's `press@` address in the window (not only those labelled `Topics/Press`), and write a
`PressEmail` row at stage `received` for any id not seen before. Only then do the existing
filters run, and each one now records a reason code on that row instead of silently passing
over it. Releases older than 72 hours get `rejected / stale`; hub copies for another title
are logged against the title they were addressed to. Spend-cap and out-of-time deferrals
leave the row at `received`, so the next tick picks it up.

### B2. Stages

```
received → parsed → triaged → rejected
                            → pitch_lead
                            → queued → published
rejected → (Rescue) → queued → published      (rescued = true)
```

- `received`: we have the message id, sender, subject, time.
- `parsed`: body and attachments read, text extracted, image candidates found.
- `triaged`: sorter verdict stored (scores, company, label, embargo, lane).
- `rejected`: has a `reasonCode`.
- `pitch_lead`: an offer of a piece; the existing pitch lane takes over.
- `queued`: accepted. Carries an optional `holdCode` when it is waiting on something
  (embargo time, QA failure, review if Q2 says so). "Held" today becomes `queued` + hold.
- `published`: has `wpPostId` and the live URL.
- `rescued` is a flag plus an event, not a dead end: a rescued release still ends at
  `published`, so the counts stay honest.

### B3. Reason codes (fixed list)

| Code | Shown as | Mapped from today's skip |
|---|---|---|
| `off_topic` | Off-topic for this title | off-topic, guide too far off-topic, comment off-topic |
| `too_salesy` | Too salesy / advertising | comment with advertising intent, advertising flag |
| `not_a_release` | Not a release (newsletter, invite, chaser) | not a release |
| `no_news` | No news and not useful enough | no news in it, guide not useful enough |
| `duplicate` | Duplicate of another copy | an earlier copy already handled, already covered by <other title> |
| `already_covered` | Story already covered on this title | already covered on <title> |
| `too_thin` | Too thin | too little text |
| `unreadable` | Attachment could not be read | attached document could not be read |
| `no_usable_image` | No usable image | new; see Q6 |
| `not_uk` | Not UK relevant | new; see Q6 |
| `embargo_problem` | Embargo problem | new as a rejection; today an unclear embargo is a hold |
| `stale` | Arrived too late (over 72h) | new; today these are invisible |
| `internal` | From our own staff or another title | new; today invisible |
| `gmail_filter` | Never labelled by the press filter | new: delivered to press@ but the Gmail filter did not label it, so the desk never saw it |
| `other` | Other | anything else, with the model's line kept as detail |

The model's own one-line explanation is kept in `reasonDetail` next to the code, so nothing
is lost. Existing rows are back-filled by matching their `[skipped: ...]` text to a code.

### B4. Rescue

A **Rescue** button on every rejected row (and the existing push on held rows). It opens a
one-line "why" box, required. On submit it records who (signed-in user), when and the reason
in a `PressEvent`, sets `rescued = true`, and runs the existing push. Only JB and Lucas see the
button (a `canRescuePress` permission, not every editor). See Q7.

### B5. Filters, routing and reassign

- Filters: title, stage, reason code, date range, and a "rescued" toggle. The existing title
  pills and counts stay.
- Each row shows the title it was routed to, and "originally sent to X" when it was moved.
- **Reassign**: a title picker on any row not yet published. It moves the row (and its
  FeedItem) to the other title, records who and when, and re-runs triage with that title's
  brief. A rejected release can be reassigned and then rescued.

### B6. Data model

New tables in `cogent-incubator`'s Prisma schema. `FeedItem` and `Article` stay as they are
and are linked, so the rest of the engine is not touched.

```prisma
model PressEmail {
  id              String   @id @default(cuid())
  site            Site     @relation(fields: [siteId], references: [id])
  siteId          String                     // the title it is routed to now
  originalSiteId  String                     // the mailbox it arrived in
  mailbox         String                     // press@fleetmagazine.co.uk
  gmailMessageId  String   @unique
  threadId        String?
  receivedAt      DateTime
  loggedAt        DateTime @default(now())
  fromName        String?
  fromEmail       String?
  senderDomain    String?                    // for sender and agency rates
  agencyDomain    String?                    // set when sender is an agency, not the company
  company         String?
  subject         String
  attachmentCount Int      @default(0)
  imageCount      Int      @default(0)
  bodyHash        String?                    // normalised body text, for duplicate groups
  dupGroupId      String?                    // same release across titles and inboxes
  stage           PressStage @default(received)
  reasonCode      PressReason?
  reasonDetail    String?
  holdCode        String?                    // embargo | qa | review | image
  lane            String?                    // release | guide | comment | pitch
  label           String?                    // press_release | industry_news
  scores          Json?                      // sorter output: relevance, newsValue, usefulness...
  embargoUntil    DateTime?
  embargoClear    Boolean?
  rescued         Boolean  @default(false)
  feedItemId      String?  @unique
  articleId       String?  @unique
  wpPostId        Int?
  liveUrl         String?
  publishedAt     DateTime?
  pageViews       Int?                       // filled later by a GA4 pull
  pageViewsAt     DateTime?
  costUsd         Float?
  events          PressEvent[]

  @@index([siteId, stage, receivedAt])
  @@index([reasonCode])
  @@index([senderDomain])
  @@index([dupGroupId])
}

model PressEvent {
  id        String   @id @default(cuid())
  email     PressEmail @relation(fields: [emailId], references: [id], onDelete: Cascade)
  emailId   String
  at        DateTime @default(now())
  kind      String   // stage | rescue | reassign | edit | republish
  fromStage String?
  toStage   String?
  actor     String   // "desk" or the user's email
  note      String?  // rescue reason, reassign from/to, which field was edited
  data      Json?

  @@index([emailId, at])
  @@index([kind, at])
}

enum PressStage { received parsed triaged rejected pitch_lead queued published }
enum PressReason { off_topic too_salesy not_a_release no_news duplicate already_covered
                   too_thin unreadable no_usable_image not_uk embargo_problem stale internal other }
```

Article gets five nullable columns for part A: `standfirst`, `whyItMatters`,
`prLabel`, `metaDescription` (if not already stored), `bodyIsSender` (true for middle-ground
pieces, so a later edit never sends the sender's text back through a rewrite).

### B7. Follow-ups this model is ready for (not built now)

| Follow-up | Already in the model |
|---|---|
| Rescues fed back into triage as examples | `PressEvent(kind = rescue)` with the note, joined to `scores`, gives per-title "the sorter said no, a person said yes because..." examples for the sort prompt |
| Sender and agency acceptance rates | `senderDomain`, `agencyDomain`, `company`, `stage` |
| Duplicate grouping across inboxes | `bodyHash`, `dupGroupId` |
| Embargo hold | `embargoUntil`, `embargoClear`, `holdCode = embargo` |
| Page-view pull-back | `wpPostId`, `liveUrl`, `pageViews`, `pageViewsAt` (GA4 is already wired for analytics) |
| Weekly digest | `PressEvent` timestamps and `stage` give received / published / rejected by reason / rescued per title per week |

---

## Testing (done 22 Dec, nothing live touched)

**Setup.** A local Postgres (PGlite) with every migration applied, and a read-only copy of
production: 15 sites, 756 press-mailbox items from the last 30 days, 238 articles. The copy
holds no site credentials and the dev server had no Google key, so no Gmail mailbox or
WordPress site could be reached. No staging WordPress exists; posts were rendered locally.

**Reason codes against the real skip lines (last 30 days, 500 emails).** 185 rejected:
off-topic 40, duplicate 63, not a release 39, too thin 18, too salesy 7, no news 4,
already covered 4, other 10. Every "other" was read; none belongs to an existing code.

**Backfill.** Created 500 log rows on the copy; a second run created none.

**Log functions** (synthetic messages): arrival logged once; dry-run ids ignored; a run
walks received, parsed, triaged and its outcome with an event each; rescue then publish
records who and why, clears the reason and adds up the cost; scheduled then live moves
queued to published; an "already claimed" run writes nothing. Agency detection checked
on 11 domains (no false hits on prolific.com, pressure-washers.co.uk).

**Body building.** Furniture, signatures and everything after a closing sign-off dropped
(a covering note's sign-off above the release is not mistaken for the end); tracking
parameters stripped; em dashes to commas; quotes kept as written; "About" kept; hard-wrapped
emails rejoined into paragraphs. Edit round trip: our parts replaced in place, sender text
and photo strips unchanged, a post hand-edited in WordPress refused.

**Real releases through the composer** (14 real emails, 8 titles, real models):

| Result | Count |
|---|---|
| Ready to publish | 10 |
| Held: our text said something the release does not (all three were real errors: wrong reform stage, "published research" the release does not claim, invented supplier detail) | 3 |
| Turned away: a story pitch, not a release | 1 |
| Kept paragraphs not word for word from the email | 0 of 10 pieces |

Cost: 6.3p a piece on average against 13.1p for today's rewrite of the same emails.
Two faults found and fixed during the run: the composer ran out of tokens while thinking on
long releases (budget raised), and the fact check read only the first 9,000 characters of
a release and was too strict about reader framing (now reads all of it and only flags
checkable facts).

**PR tab** (local dev server, test login): stage and reason filters and counts correct;
Rescue needs a reason and stopped at "no WordPress credentials" without logging a false
rescue. Reassign and Edit were exercised in code, not clicked through: the dev server
would not stay up on this laptop (a Windows file-watcher fault with the nested worktree
path). A production build of the branch compiles every page.

**Legacy uploader** (staff-layouts-app): helper checks pass (body kept, dashes out, heading
level follows the title, warnings for figures and quotation marks). Not run end to end
against Opus or WordPress.

## Rollout (needs JB's go-ahead before anything goes live)

Nothing below has been done. Each step waits for JB.

**Where the code is.** `cogent-incubator`, branch `pr-pipeline` (local commit, not pushed).
Legacy uploader: `staff-layouts-app`, its own branch, for a PR Tom merges.

**Order, with what changes on the sites at each step**

1. **Merge and deploy `pr-pipeline`; run migration `20261222160000_press_log`.**
   Adds two tables and five nullable Article columns. Nothing on any site changes.
   *Conflicts to resolve first:* the unmerged branch `press-late-pictures` also edits
   `lib/press-intake.js`, and `claude/advertising-enquiries` adds migration
   `20261222120000_advertising_enquiries` (already applied to production). Mine is
   timestamped after it on purpose.
2. **Backfill.** `node --import ./scripts/node-resolve-hook.mjs --env-file=.env
   scripts/press-log-backfill.mjs --days 90` (dry), then with `--write`. Writes log rows
   only. Nothing on any site changes.
3. **Part B is then live on the PR tab:** stages, reason codes, filters, Rescue (JB and
   Lucas, set by GlobalSetting `press_rescuers`, default `jb,lucas`), Reassign. The desk also
   starts logging arrivals, including emails it never saw (`gmail_filter`, `stale`). No
   site changes. A rescue or reassign publishes exactly as today's Push does.
4. **Part A, one title first.** Set GlobalSetting `press_middle_ground` to one slug
   (suggest `data-centre-today` or `retail-business-magazine`, the lowest volume). From the
   next release on that title only, a published PR looks like section A instead of a
   rewrite. Existing posts are not touched. Unset or `off` turns it straight back off.
5. **Part A, all fleet titles** (`all`) after JB has looked at a day of output.
6. **Legacy uploader PR** (MEPCA, Hotel, Bar, TGM, Care Home). Changes drafts made from the
   uploader after merge; nothing already on those sites changes. Hotel and Bar keep capital
   headlines, MEPCA keeps its category links and company backlink, Care Home keeps its
   rules.

**Per title, when Part A is switched on**

| Title | What changes on the site |
|---|---|
| All 15 fleet titles (Airport Business, Barbering Business, Data Centre Today, Dental Business News, FM Weekly, Golf Resort, Gym Business News, Nursery Daily, Retail Business, Senior Lifestyle Business, Smart Farming News, Smart SME, Stadium and Arena Business, The Fleet Magazine, Travel Business News) | New press-release posts only: our headline, a label line, our standfirst, a "Why it matters for <Title> readers" section, the release as sent, "More on <Title>" links, a source line, and a `Press release` or `Industry news` WordPress tag (created on first use). Guides, comment roundups and pitched pieces unchanged. |
| MEPCA, Hotel, Bar, TGM, Care Home | Same parts, in uploader drafts only, after the legacy PR is merged. |

Nothing touches any site's logo, brand colour or theme.

## Decisions (JB approved the spec on 22 Dec; these defaults were announced and stand unless changed)

1. Built in `cogent-incubator`.
2. Auto-publish stays. Editors change our parts after a piece is live from the PR tab
   (Edit), which updates the live post in place without touching the sender's text or the
   photo strips. A post edited by hand in WordPress is refused rather than overwritten.
3. Part A applies to the legacy uploader too.
4. Releases lane only.
5. Em dashes in the sender's text become commas (punctuation only).
6. "No usable image" and "not UK" are codes for manual use only; nothing rejects on them
   automatically.
7. Rescue: JB and Lucas only.
8. No staging WordPress: tests render the post locally and stop there.
