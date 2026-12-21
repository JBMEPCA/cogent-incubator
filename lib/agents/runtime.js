// Agent runtime: state transitions, real token accounting, and the message bus
// the Director reads. Every model call an agent makes is costed from actual
// usage, so the Finance Manager reports measurements rather than estimates.
import Anthropic from "@anthropic-ai/sdk";
import { prisma, forSite } from "../prisma";
import { AGENTS, costOf } from "./registry";
import { meteringBuffer, runMetered } from "./meter";

const DEFAULT_MODEL = "claude-opus-4-8";

/**
 * Which model an agent thinks with.
 *
 * The writing agents stay on the default; the ones whose job is triage declare
 * a cheaper model in the registry. A per-call `model` argument still wins, so
 * one expensive step inside an otherwise cheap agent remains possible.
 */
const modelFor = (key) => AGENTS[key]?.model || DEFAULT_MODEL;

/**
 * The thinking config a given model will actually accept.
 *
 * Adaptive thinking arrived with the 4.6 generation. Haiku 4.5 rejects it
 * outright with a 400 — which is exactly what moving the Director onto Haiku
 * produced: the agent died before it could commission anything, and the error
 * named the parameter rather than the model, so it read as a bug in the call.
 *
 * Omitted rather than translated to the older budget_tokens form on purpose:
 * the agents given a cheaper model are the ones doing triage, and triage is
 * the work that does not need to think.
 */
const NO_ADAPTIVE_THINKING = new Set(["claude-haiku-4-5"]);
const thinkingFor = (model) =>
  NO_ADAPTIVE_THINKING.has(model) ? undefined : { type: "adaptive" };

export async function ensureAgents(siteId) {
  const db = forSite(siteId);
  for (const a of Object.values(AGENTS)) {
    await db.agent.upsert({
      // Agent's primary key is (siteId, key) now, so a unique lookup has to
      // name both. forSite() can stamp the site onto `create`, but it cannot
      // rewrite a `where` that Prisma has already rejected as not-unique.
      where: { siteId_key: { siteId, key: a.key } },
      update: { name: a.name, role: a.role, goal: a.goal },
      create: { key: a.key, name: a.name, role: a.role, goal: a.goal },
    });
  }
}

export async function setState(siteId, key, state, currentTask = null, detail = null) {
  const db = forSite(siteId);
  await db.agent.updateMany({
    where: { key },
    data: {
      state,
      currentTask,
      detail,
      ...(state === "working" ? { startedAt: new Date() } : {}),
      ...(state === "idle" ? { startedAt: null } : {}),
    },
  });
}

// A platform timeout kills a run outright: nothing reaches the endedAt write,
// and because `ok` defaults to true the row reads as a clean success costing
// $0. That is how the Editor came to be killed on every scheduled tick for two
// days without anything on the page looking wrong. Anything still open long
// past the 60s function limit is dead, so close it honestly.
const RUN_TIMEOUT_MS = 5 * 60 * 1000;

export async function reapStaleRuns(siteId) {
  const db = forSite(siteId);
  const stale = await db.agentRun.findMany({
    where: { endedAt: null, startedAt: { lt: new Date(Date.now() - RUN_TIMEOUT_MS) } },
    select: { id: true, agentKey: true },
  });
  if (!stale.length) return 0;

  await db.agentRun.updateMany({
    where: { id: { in: stale.map((r) => r.id) } },
    data: { ok: false, error: "killed before it finished (function timed out)", endedAt: new Date() },
  });

  // Left alone the agent also stays on "working" for ever, which is the one
  // state the office draws as someone sat at their desk.
  for (const r of stale) {
    await db.agent.updateMany({
      where: { key: r.agentKey, state: "working" },
      data: { state: "idle", currentTask: null, startedAt: null, detail: "Last run was cut short before it finished" },
    });
  }
  return stale.length;
}

// A failed run marks its agent blocked, and only that agent's next SUCCESSFUL
// run cleared it. For an agent with one slot a day, one bad reply meant a red
// light until tomorrow and an entry in Needs you that nobody could act on
// (Barbering's Instagram, 7 Oct 2026). Most failures are one-offs, so a blocked
// agent goes back on duty by itself after an hour. Only a run of failures in a
// row is a real fault, and that stays blocked until a person looks at it.
export const BLOCK_RECOVER_MS = 60 * 60 * 1000;
export const BLOCK_STREAK = 3;

/** Consecutive failed runs, newest first, for one agent. */
export async function failStreak(siteId, key) {
  const runs = await forSite(siteId).agentRun.findMany({
    where: { agentKey: key, endedAt: { not: null } },
    orderBy: { startedAt: "desc" },
    take: BLOCK_STREAK,
    select: { ok: true, endedAt: true, error: true },
  });
  let n = 0;
  while (n < runs.length && !runs[n].ok) n++;
  return { streak: n, lastFailedAt: runs[0] && !runs[0].ok ? runs[0].endedAt : null, error: runs[0]?.error || null };
}

export async function recoverBlocked(siteId) {
  const db = forSite(siteId);
  const blocked = await db.agent.findMany({ where: { state: "blocked" }, select: { key: true } });
  const recovered = [];
  for (const { key } of blocked) {
    const { streak, lastFailedAt, error } = await failStreak(siteId, key);
    if (streak >= BLOCK_STREAK) continue;
    // Its latest run succeeded, or the failure is an hour old: back on duty.
    if (streak === 0 || (lastFailedAt && Date.now() - lastFailedAt.getTime() > BLOCK_RECOVER_MS)) {
      await setState(siteId, key, "idle", null, error ? `Back on duty after a failed run: ${error.slice(0, 160)}` : null);
      recovered.push(key);
    }
  }
  return recovered;
}

export async function say(siteId, fromKey, toKey, subject, body = null, kind = "report") {
  const db = forSite(siteId);
  return db.agentMessage.create({ data: { fromKey, toKey, subject, body, kind } });
}

/**
 * Run one agent turn. Handles state, timing, cost accounting and failure
 * capture, and hands the body a `think()` that meters every model call.
 */
export async function runAgent(site, key, trigger, task, body) {
  const siteId = site.id;
  const db = forSite(siteId);

  // The spend cap is checked HERE, before the run row exists, because this is
  // the one place every agent turn passes through — scheduled ticks and manual
  // wakes alike. A cap that only covered the cron would be no cap at all.
  //
  // Idle, not blocked: being on budget is a decision that was made deliberately
  // in Settings, not a fault. Marking it blocked would turn the Engine Room
  // light red and put a working title on the same footing as a crashing one.
  const { spendStatus, capReachedNote } = await import("../spend");
  const budget = await spendStatus(siteId);
  if (budget.over) {
    const note = capReachedNote(budget);
    await setState(siteId, key, "idle", null, note);
    return { skipped: "spend_cap", summary: note, spent: budget.spent, cap: budget.cap };
  }

  const run = await db.agentRun.create({ data: { agentKey: key, trigger, summary: task } });
  await setState(siteId, key, "working", task, null);

  let totals = { input: 0, output: 0, cost: 0, model: null };
  // Held here rather than inside the metered scope so the delegated spend is
  // still readable when the turn throws — a failed run costs real money and
  // used to record none of it.
  const metered = meteringBuffer();
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const think = async ({ system, user, maxTokens = 4000, model = modelFor(key), images = [], effort }) => {
    const content = images.length
      ? [...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.type, data: i.data } })), { type: "text", text: user }]
      : user;
    const thinking = thinkingFor(model);
    // Streamed, then collected. The SDK refuses a NON-streaming request whose
    // max_tokens implies a long run (roughly anything past 21k), which is what
    // stopped every Editor when drafting went to 32k in August. Streaming has
    // no such limit and returns the identical message, so every agent can be
    // given the budget its thinking actually needs.
    const res = await client.messages
      .stream({
        model,
        max_tokens: maxTokens,
        ...(thinking ? { thinking } : {}),
        ...(effort ? { output_config: { effort } } : {}),
        system,
        messages: [{ role: "user", content }],
      })
      .finalMessage();
    const u = res.usage || {};
    const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    const outTok = u.output_tokens || 0;
    totals.input += inTok;
    totals.output += outTok;
    // Priced from the usage object, not the token total: a cache read costs a
    // tenth of fresh input, and summing the three counts then charging all of
    // them at the input rate would report a saving that never appears.
    totals.cost += costOf(model, u);
    totals.model = model;
    if (res.stop_reason === "refusal") throw new Error("model refused");
    let text = "";
    for (const b of res.content) if (b.type === "text") text += b.text;
    // max_tokens caps thinking AND visible output together, so adaptive
    // thinking on a tight budget returns a reply cut off mid-sentence. Every
    // caller here asks for JSON and parses it in a try/catch, so a truncated
    // reply became an empty result and a successful-looking run: the Researcher
    // reported "proposed 0 topics", ok:true, twice, for 10p a time. Failing
    // loudly is the only way that surfaces.
    if (res.stop_reason === "max_tokens") {
      throw new Error(
        `reply truncated at max_tokens (${maxTokens}); thinking and output share this budget, so raise it for this call`
      );
    }
    return text.trim();
  };

  // Lets an agent narrate what it is doing, which is what the office view shows.
  const progress = (detail) => setState(siteId, key, "working", task, detail);

  // Idempotent: the catch path folds too, and a turn that throws after a
  // partial success must not have its delegated spend counted twice.
  let folded = false;
  const fold = () => {
    if (folded) return;
    folded = true;
    totals.input += metered.input;
    totals.output += metered.output;
    totals.cost += metered.cost;
    totals.model = totals.model || metered.model;
  };

  try {
    const result = await runMetered(metered, () =>
      body({ think, progress, say: (to, subject, b, kind) => say(siteId, key, to, subject, b, kind) })
    );
    fold();
    await db.agentRun.update({
      where: { id: run.id },
      data: {
        ok: true,
        summary: result?.summary || task,
        articleId: result?.articleId || null,
        model: totals.model,
        inputTokens: totals.input,
        outputTokens: totals.output,
        costUsd: totals.cost,
        endedAt: new Date(),
      },
    });
    await setState(siteId, key, "idle", null, result?.summary || null);
    await db.agent.updateMany({ where: { key }, data: { lastRunAt: new Date() } });
    return { ok: true, ...result, cost: totals.cost };
  } catch (e) {
    fold();
    await db.agentRun.update({
      where: { id: run.id },
      data: {
        ok: false,
        error: e.message?.slice(0, 500),
        model: totals.model,
        inputTokens: totals.input,
        outputTokens: totals.output,
        costUsd: totals.cost,
        endedAt: new Date(),
      },
    });
    await setState(siteId, key, "blocked", task, e.message?.slice(0, 200));
    // A blocked agent is the Director's problem, so it always hears about it --
    // unless it IS the Director, in which case this only puts a report in its
    // own inbox that it will rule on next tick and reply to itself about, for
    // ever. That loop kept a one-off credit failure alive for two days.
    if (key !== "director") {
      await say(siteId, key, "director", `Blocked: ${task}`, e.message?.slice(0, 400), "conflict");
    }
    return { ok: false, error: e.message, cost: totals.cost };
  }
}

// Snapshot for the office view: every agent, what it is doing, and how it has
// been performing lately.
export async function officeState(siteId) {
  const db = forSite(siteId);
  await ensureAgents(siteId);
  const agents = await db.agent.findMany();
  const since = new Date(Date.now() - 7 * 864e5);

  const runs = await db.agentRun.groupBy({
    by: ["agentKey"],
    where: { startedAt: { gte: since } },
    _sum: { costUsd: true, inputTokens: true, outputTokens: true },
    _count: true,
  });
  const recent = await db.agentRun.findMany({
    orderBy: { startedAt: "desc" },
    take: 40,
    select: { id: true, agentKey: true, summary: true, ok: true, error: true, costUsd: true, startedAt: true, endedAt: true },
  });
  const messages = await db.agentMessage.findMany({
    orderBy: { createdAt: "desc" },
    take: 25,
    select: { id: true, fromKey: true, toKey: true, kind: true, subject: true, resolved: true, createdAt: true },
  });

  return {
    agents: agents.map((a) => {
      const s = runs.find((r) => r.agentKey === a.key);
      return {
        ...a,
        meta: AGENTS[a.key],
        weekRuns: s?._count || 0,
        weekCost: s?._sum.costUsd || 0,
        recent: recent.filter((r) => r.agentKey === a.key).slice(0, 6),
      };
    }),
    messages,
    totals: {
      weekCost: runs.reduce((s, r) => s + (r._sum.costUsd || 0), 0),
      weekRuns: runs.reduce((s, r) => s + r._count, 0),
    },
  };
}
