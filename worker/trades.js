// Trade proposals: propose / list / respond. Pending proposals are stored in D1 (env.DB) and are only
// ever returned to the two GMs involved (each request carries that GM's password).
//
// A proposal stays open across periods until it is answered, or the season's trade deadline passes (then it is
// expired; see tradeCutoff). An accepted trade takes effect in the NEXT period's roster (latest rosters_pNN.csv + 1)
// as of when it is accepted. Accepting requires only the *other* GM: proposing counts as the proposer's approval.
import { csvParse, ghFile, gh, HttpError } from "./lib.js";
import { authenticate, assertAdmin } from "./accounts.js";
import { makeMailer, sendDiscord } from "./email.js";
import { sortTransactions } from "../src/components/transactionRules.js";
import { tradeProblem, tradingClosed, SEASON, TEAM, PLAYER, PICK, TRADE_ID } from "../src/components/tradeRules.js";

const MAX_ITEMS = 15; // per side
const MAX_OPEN = 20; // open outgoing proposals per team
const MAX_NOTE = 500;
const MAX_CONSIDERATIONS = 500;

const pad = (n) => String(n).padStart(2, "0");
const bad = (message) => new HttpError(400, message);
const keyOf = (i) => `${i.kind}|${i.ref}|${i.pick_season}`;
const sqlTrue = "t.status = 'ACCEPTED'";

export async function handleTrades(action, body, env, execCtx, client) {
  if (action === "admin-list") return adminList(body, env, client); // commissioner: no team, own password
  if (action === "admin-test-discord") return adminTestDiscord(body, env, client);
  if (!SEASON.test(body.season ?? "") || !TEAM.test(body.team ?? "") || typeof body.password !== "string")
    throw bad("Invalid request");
  if (!env.DB) throw new HttpError(500, "Trade database is not configured");
  const ctx = await loadContext(env, body.season); // also rejects non-current seasons before we look for their owners.csv
  const owners = await authenticate(env, body.season, body.team, body.password, client);
  const mail = makeMailer(env, owners, execCtx); // trade emails; best-effort and a no-op until EmailJS is configured
  switch (action) {
    case "propose": return propose(body, env, ctx, owners, mail);
    case "list": return list(body, env, ctx);
    case "respond": return respond(body, env, ctx, mail);
    case "republish": return republish(env, ctx);
    default: throw new HttpError(404, "Unknown trades endpoint");
  }
}

// ---- Season / period context -------------------------------------------------------------

export async function loadContext(env, season) {
  const seasons = csvParse((await ghFile(env, "src/data/static/seasons.csv")) ?? "");
  const current = seasons.find((s) => s.current === "true")?.season;
  if (season !== current) throw bad(`${season} is not the current season`);
  const dir = `src/data/static/${season}/rosters`;
  const res = await gh(env, `contents/${dir}`);
  if (!res.ok) throw new HttpError(502, "Could not read rosters");
  const periods = (await res.json()).map((f) => /^rosters_p(\d+)\.csv$/.exec(f.name)?.[1]).filter(Boolean).map(Number);
  if (!periods.length) throw new HttpError(502, "No rosters found");
  const latest = Math.max(...periods);
  const index = seasons.findIndex((s) => s.season === season);
  const nextSeason = seasons[index + 1]?.season;
  const deadline = seasons[index].tradeDeadline || null;
  return { season, nextSeason, dir, latest, period: latest + 1, deadline, closed: tradingClosed(deadline) };
}

// Who owns what according to the latest roster file and the draft_picks files (current + next season), with the
// free-agent signings, waiver cuts and claims the commissioner has recorded for the period already applied (they happen before
// any trade, so a player signed this period can be traded and one waived can't).
export async function loadOwnership(env, ctx) {
  const draftSeasons = [ctx.season, ctx.nextSeason].filter(Boolean);
  const [rosterText, transactionsText, ...pickTexts] = await Promise.all([
    ghFile(env, `${ctx.dir}/rosters_p${pad(ctx.latest)}.csv`),
    ghFile(env, `src/data/static/${ctx.season}/transactions/transactions_p${pad(ctx.period)}.json`),
    ...draftSeasons.map((s) => ghFile(env, `src/data/static/${s}/draft_picks.csv`)),
  ]);
  if (rosterText === null) throw new HttpError(502, "Could not read the latest roster");
  const playerOwner = new Map();
  const sizes = new Map();
  for (const r of csvParse(rosterText)) {
    playerOwner.set(r.ID, r.ABBR);
    sizes.set(r.ABBR, (sizes.get(r.ABBR) ?? 0) + 1);
  }
  const signed = new Set(); // signed this period: on the roster, but not tradable until the next period
  for (const t of sortTransactions(transactionsText ? JSON.parse(transactionsText).transactions ?? [] : [])) {
    if (t.type === "sign" && !playerOwner.has(t.player)) {
      playerOwner.set(t.player, t.team);
      signed.add(t.player);
      sizes.set(t.team, (sizes.get(t.team) ?? 0) + 1);
    } else if (t.type === "claim" && playerOwner.get(t.player) === t.from) {
      playerOwner.set(t.player, t.team);
      sizes.set(t.from, sizes.get(t.from) - 1);
      sizes.set(t.team, (sizes.get(t.team) ?? 0) + 1);
    } else if (t.type === "waive" && playerOwner.get(t.player) === t.team) {
      playerOwner.delete(t.player);
      sizes.set(t.team, sizes.get(t.team) - 1);
    }
  }
  const pickOwner = new Map();
  draftSeasons.forEach((s, i) => {
    if (pickTexts[i]) for (const r of csvParse(pickTexts[i])) pickOwner.set(`${s}|${r.PICK}`, r.OWNER);
  });
  return { playerOwner, pickOwner, sizes, signed };
}

// Items of trades both GMs already accepted for this period, oldest trade first (they take effect in this order).
async function acceptedItems(env, ctx) {
  const { results } = await env.DB.prepare(
    `SELECT i.kind, i.ref, i.pick_season, i.giver, i.receiver FROM trade_items i
     JOIN trades t ON t.id = i.trade_id
     WHERE ${sqlTrue} AND t.season = ? AND t.period = ?
     ORDER BY t.responded_at, t.created_at, t.id`
  ).bind(ctx.season, ctx.period).all();
  return results;
}

// Ownership once the already-accepted trades for the period have happened. A trade is checked against THIS, not the
// roster file, so an asset a team is about to receive can be traded onward, and one it already gave away can't be
// offered again.
function effectiveOwnership(own, accepted) {
  const eff = { playerOwner: new Map(own.playerOwner), pickOwner: new Map(own.pickOwner), sizes: new Map(own.sizes), signed: own.signed };
  for (const it of accepted) {
    if (it.kind === "player") {
      eff.playerOwner.set(it.ref, it.receiver);
      eff.sizes.set(it.giver, (eff.sizes.get(it.giver) ?? 0) - 1);
      eff.sizes.set(it.receiver, (eff.sizes.get(it.receiver) ?? 0) + 1);
    } else {
      eff.pickOwner.set(`${it.pick_season}|${it.ref}`, it.receiver);
    }
  }
  return eff;
}

// ---- Validation --------------------------------------------------------------------------

function parseSide(side, label) {
  const players = side?.players ?? [];
  const picks = side?.picks ?? [];
  if (!Array.isArray(players) || !Array.isArray(picks) || players.length + picks.length > MAX_ITEMS)
    throw bad(`Invalid ${label}`);
  if (!players.every((p) => typeof p === "string" && PLAYER.test(p))) throw bad(`Invalid players in ${label}`);
  if (!picks.every((p) => p && typeof p.pick === "string" && PICK.test(p.pick) && typeof p.season === "string" && SEASON.test(p.season)))
    throw bad(`Invalid picks in ${label}`);
  return [
    ...players.map((ref) => ({ kind: "player", ref, pick_season: "" })),
    ...picks.map((p) => ({ kind: "pick", ref: p.pick, pick_season: p.season })),
  ];
}

// Throws unless `from` really owns `give`, `to` really owns `get` (per `own`, the ownership after already-accepted
// trades), and both rosters stay within MIN_ROSTER..MAX_ROSTER players. `force` (the GM chose to go ahead anyway, expecting
// waivers or signings to fix the sizes before the period starts) skips the size check and nothing else.
function validateTrade(own, from, to, give, get, force) {
  const justSigned = [...give, ...get].find((it) => it.kind === "player" && own.signed?.has(it.ref));
  if (justSigned) throw bad(`${justSigned.ref} was signed as a free agent this period and cannot be traded until the next period`);
  const leg = (giver, receiver, items) => ({
    giver, receiver,
    players: items.filter((it) => it.kind === "player").map((it) => it.ref),
    picks: items.filter((it) => it.kind === "pick").map((it) => ({ season: it.pick_season, pick: it.ref })),
  });
  const problem = tradeProblem([leg(from, to, give), leg(to, from, get)], {
    playerOwner: (id) => own.playerOwner.get(id),
    pickOwner: (season, pick) => own.pickOwner.get(`${season}|${pick}`),
    size: (team) => own.sizes.get(team) ?? 0,
  }, { rosterSize: !force });
  if (problem) throw bad(problem);
}

// ---- Presentation ------------------------------------------------------------------------

// "Expired" and "applied" are derived, not stored: an open offer expires with the trade deadline, and an accepted trade
// is applied once its period's roster file exists.
const effectiveStatus = (t, ctx) => {
  if (t.status === "PROPOSED" && ctx.closed) return "EXPIRED";
  return t.status === "ACCEPTED" && t.period <= ctx.latest ? "APPLIED" : t.status;
};

// give = what the proposer (from_team) sends; get = what the proposer receives.
function sides(t, items) {
  const side = (giver) => ({
    players: items.filter((i) => i.giver === giver && i.kind === "player").map((i) => i.ref),
    picks: items.filter((i) => i.giver === giver && i.kind === "pick").map((i) => ({ pick: i.ref, season: i.pick_season })),
  });
  return { give: side(t.from_team), get: side(t.to_team) };
}

function present(t, items, ctx) {
  return {
    // an open offer would take effect in the next period if accepted now; the stored period is when it was made
    id: t.id, season: t.season, period: t.status === "PROPOSED" && !ctx.closed ? ctx.period : t.period, from: t.from_team, to: t.to_team,
    status: effectiveStatus(t, ctx), note: t.note, considerations: t.considerations ?? null, counters: t.counters,
    createdAt: t.created_at, respondedAt: t.responded_at,
    ...sides(t, items),
  };
}

// ---- Endpoints ---------------------------------------------------------------------------

// Commissioner view: every proposal of the season, whoever it involves, with private notes. Read-only.
// Protected by the ADMIN_PASSWORD secret (not a GM password); unset means the endpoint is off.
async function adminList(body, env, client) {
  if (!SEASON.test(body.season ?? "") || typeof body.password !== "string") throw bad("Invalid request");
  await assertAdmin(env, body.password, client);
  const ctx = await loadContext(env, body.season);
  const { results: trades } = await env.DB.prepare(`SELECT * FROM trades WHERE season = ? ORDER BY created_at DESC LIMIT 500`).bind(body.season).all();
  const { results: items } = await env.DB.prepare(
    `SELECT i.* FROM trade_items i JOIN trades t ON t.id = i.trade_id WHERE t.season = ? ORDER BY i.kind DESC, i.pick_season, i.ref`
  ).bind(body.season).all();
  const byTrade = new Map();
  for (const i of items) byTrade.set(i.trade_id, [...(byTrade.get(i.trade_id) ?? []), i]);
  return { period: ctx.period, deadline: ctx.deadline, closed: ctx.closed, trades: trades.map((t) => present(t, byTrade.get(t.id) ?? [], ctx)) };
}

// Commissioner check of the Discord webhook the Worker actually holds: posts one clearly labelled test message and
// reports whether Discord accepted it, plus the shape of the secret (never its value).
async function adminTestDiscord(body, env, client) {
  if (typeof body.password !== "string") throw bad("Invalid request");
  await assertAdmin(env, body.password, client);
  const url = env.DISCORD_WEBHOOK_URL ?? "";
  const shape = {
    configured: url !== "",
    length: url.length,
    looksLikeWebhook: /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(url),
    hasWhitespaceOrQuotes: /[\s"']/.test(url),
  };
  const posted = await sendDiscord(env, "Test message from the FHL dashboard Worker (commissioner check). Please ignore.");
  return { ok: posted, ...shape }; // on failure the HTTP status is in the Worker log (wrangler tail)
}

async function list(body, env, ctx) {
  const { team, season } = body;
  const { results: trades } = await env.DB.prepare(
    `SELECT * FROM trades WHERE season = ? AND (from_team = ? OR to_team = ?) ORDER BY created_at DESC LIMIT 200`
  ).bind(season, team, team).all();
  const { results: items } = await env.DB.prepare(
    `SELECT i.* FROM trade_items i JOIN trades t ON t.id = i.trade_id
     WHERE t.season = ? AND (t.from_team = ? OR t.to_team = ?)
     ORDER BY i.kind DESC, i.pick_season, i.ref`
  ).bind(season, team, team).all();
  return { period: ctx.period, deadline: ctx.deadline, closed: ctx.closed, trades: trades.map((t) => present(t, items.filter((i) => i.trade_id === t.id), ctx)) };
}

function assertTradingOpen(ctx) {
  if (ctx.closed) throw new HttpError(409, `The trade deadline (${ctx.deadline}) has passed`);
}

async function propose(body, env, ctx, owners, mail) {
  assertTradingOpen(ctx);
  const from = body.team;
  const to = body.to;
  if (!TEAM.test(to ?? "") || to === from || !owners.some((o) => o.ABBR === to)) throw bad("Invalid trade partner");
  const note = body.note == null ? null : String(body.note).slice(0, MAX_NOTE).trim() || null;
  const considerations = body.considerations == null ? null : String(body.considerations).slice(0, MAX_CONSIDERATIONS).trim() || null;
  const giveItems = parseSide(body.give, "give");
  const getItems = parseSide(body.get, "get");
  if (!giveItems.length && !getItems.length) throw bad("A trade needs at least one player or pick");
  if (new Set([...giveItems, ...getItems].map(keyOf)).size !== giveItems.length + getItems.length)
    throw bad("The same player or pick appears twice");

  let countered = null;
  if (body.counters != null) {
    if (!TRADE_ID.test(body.counters)) throw bad("Invalid counter-offer reference");
    countered = await env.DB.prepare("SELECT * FROM trades WHERE id = ?").bind(body.counters).first();
    if (!countered || countered.to_team !== from || countered.from_team !== to || countered.status !== "PROPOSED" || countered.season !== ctx.season)
      throw bad("That proposal can't be countered");
  }

  const [baseOwn, accepted, open] = await Promise.all([
    loadOwnership(env, ctx),
    acceptedItems(env, ctx),
    env.DB.prepare("SELECT COUNT(*) AS n FROM trades WHERE from_team = ? AND season = ? AND status = 'PROPOSED'")
      .bind(from, ctx.season).first(),
  ]);
  if (open.n >= MAX_OPEN) throw new HttpError(429, "Too many open proposals; withdraw some first");
  validateTrade(effectiveOwnership(baseOwn, accepted), from, to, giveItems, getItems, body.force === true);

  const now = new Date().toISOString();
  if (countered) {
    const r = await env.DB.prepare("UPDATE trades SET status = 'COUNTERED', responded_at = ? WHERE id = ? AND status = 'PROPOSED'")
      .bind(now, countered.id).run();
    if (!r.meta.changes) throw new HttpError(409, "That proposal was just changed by the other GM");
  }
  const id = crypto.randomUUID();
  const insertItem = (it, giver, receiver) =>
    env.DB.prepare("INSERT INTO trade_items (trade_id, kind, ref, pick_season, giver, receiver) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, it.kind, it.ref, it.pick_season, giver, receiver);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO trades (id, season, period, from_team, to_team, note, considerations, counters, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, ctx.season, ctx.period, from, to, note, considerations, countered?.id ?? null, now),
    ...giveItems.map((it) => insertItem(it, from, to)),
    ...getItems.map((it) => insertItem(it, to, from)),
  ]);
  const side = (items) => ({
    players: items.filter((i) => i.kind === "player").map((i) => i.ref),
    picks: items.filter((i) => i.kind === "pick").map((i) => ({ pick: i.ref, season: i.pick_season })),
  });
  await mail(countered ? "countered" : "proposed", { id, season: ctx.season, period: ctx.period, deadline: ctx.deadline, from, to, note, considerations, give: side(giveItems), get: side(getItems) });
  return { ok: true, id, period: ctx.period };
}

async function respond(body, env, ctx, mail) {
  const { team } = body;
  if (!TRADE_ID.test(body.id ?? "")) throw bad("Invalid trade id");
  if (!["accept", "decline", "withdraw"].includes(body.decision)) throw bad("Invalid decision");
  // A trade you're not part of looks exactly like a trade that doesn't exist.
  const trade = await env.DB.prepare("SELECT * FROM trades WHERE id = ?").bind(body.id).first();
  if (!trade || (trade.from_team !== team && trade.to_team !== team)) throw new HttpError(404, "Trade not found");
  if (trade.status !== "PROPOSED") throw new HttpError(409, `This trade is already ${trade.status.toLowerCase()}`);
  if (trade.season !== ctx.season) throw new HttpError(409, "This proposal is from another season");
  assertTradingOpen(ctx);

  const now = new Date().toISOString();
  // What the notification emails need to know about this trade (the proposer's private note only goes to the other GM).
  const mailInfo = (items) => ({
    id: trade.id, season: trade.season, period: ctx.period, from: trade.from_team, to: trade.to_team, note: trade.note, considerations: trade.considerations,
    ...sides(trade, items),
  });
  const finish = async (status, event) => {
    const r = await env.DB.prepare("UPDATE trades SET status = ?, responded_at = ? WHERE id = ? AND status = 'PROPOSED'")
      .bind(status, now, trade.id).run();
    if (!r.meta.changes) throw new HttpError(409, "This trade was just changed");
    const { results } = await env.DB.prepare("SELECT * FROM trade_items WHERE trade_id = ?").bind(trade.id).all();
    await mail(event, mailInfo(results));
    return { ok: true, status };
  };

  if (body.decision === "withdraw") {
    if (trade.from_team !== team) throw new HttpError(403, "Only the proposer can withdraw a trade");
    return finish("WITHDRAWN", "withdrawn");
  }
  if (trade.to_team !== team) throw new HttpError(403, "Only the other GM can respond to a proposal");
  if (body.decision === "decline") return finish("DECLINED", "declined");

  // Accept: re-check everything against current data, then commit atomically.
  const { results: items } = await env.DB.prepare("SELECT * FROM trade_items WHERE trade_id = ?").bind(trade.id).all();
  const [baseOwn, accepted] = await Promise.all([loadOwnership(env, ctx), acceptedItems(env, ctx)]);
  const own = effectiveOwnership(baseOwn, accepted);
  try {
    validateTrade(own, trade.from_team, trade.to_team,
      items.filter((i) => i.giver === trade.from_team), items.filter((i) => i.giver === trade.to_team), body.force === true);
  } catch (e) {
    // If a team no longer owns something it was to give (traded or waived since it was proposed), this proposal can't
    // happen as written. Other problems (roster size) can clear up in a later period, so it stays open.
    const gone = items.some((i) => (i.kind === "player" ? own.playerOwner.get(i.ref) : own.pickOwner.get(`${i.pick_season}|${i.ref}`)) !== i.giver);
    if (e instanceof HttpError && gone) await env.DB.prepare("UPDATE trades SET status = 'VOID', responded_at = ? WHERE id = ? AND status = 'PROPOSED'").bind(now, trade.id).run();
    throw e;
  }

  // Single statement so two simultaneous accepts can't both succeed when the same team gives the same asset in both.
  // (Same asset with a DIFFERENT giver is fine: that's an asset being traded onward after it was acquired.)
  const r = await env.DB.prepare(
    `UPDATE trades SET status = 'ACCEPTED', responded_at = ?, period = ?
     WHERE id = ? AND status = 'PROPOSED' AND NOT EXISTS (
       SELECT 1 FROM trade_items a
       JOIN trade_items b ON b.kind = a.kind AND b.ref = a.ref AND b.pick_season = a.pick_season
                         AND b.giver = a.giver AND b.trade_id <> a.trade_id
       JOIN trades t ON t.id = b.trade_id AND ${sqlTrue} AND t.season = trades.season AND t.period = ?
       WHERE a.trade_id = trades.id)`
  ).bind(now, ctx.period, trade.id, ctx.period).run();
  if (!r.meta.changes) throw new HttpError(409, "This trade conflicts with one that was just accepted");

  // Other open proposals in which the same team gives any of these assets can't happen any more.
  await env.DB.prepare(
    `UPDATE trades SET status = 'VOID', responded_at = ?
     WHERE status = 'PROPOSED' AND season = ? AND id <> ? AND EXISTS (
       SELECT 1 FROM trade_items a JOIN trade_items b
         ON b.kind = a.kind AND b.ref = a.ref AND b.pick_season = a.pick_season AND b.giver = a.giver AND b.trade_id = ?
       WHERE a.trade_id = trades.id)`
  ).bind(now, trade.season, trade.id, trade.id).run();

  const { published } = await publishAccepted(env, trade.season, ctx.period);
  await mail("accepted", mailInfo(items));
  return { ok: true, status: "ACCEPTED", published };
}

// Sends the "Record Trades" workflow ALL accepted trades for the period (not just the newest one): GitHub keeps only
// one queued run per workflow, so a run can be dropped, and the next run must be able to make up for it. The
// workflow merges by id, so repeats are harmless. Private notes are not included (the trade log is public).
async function publishAccepted(env, season, period) {
  const { results: trades } = await env.DB.prepare(
    "SELECT * FROM trades WHERE status = 'ACCEPTED' AND season = ? AND period = ? ORDER BY responded_at, created_at, id"
  ).bind(season, period).all();
  if (!trades.length) return { published: true, count: 0 };
  const { results: items } = await env.DB.prepare(
    `SELECT i.* FROM trade_items i JOIN trades t ON t.id = i.trade_id
     WHERE t.status = 'ACCEPTED' AND t.season = ? AND t.period = ? ORDER BY i.kind DESC, i.pick_season, i.ref`
  ).bind(season, period).all();
  const dispatch = await gh(env, "dispatches", {
    method: "POST",
    body: JSON.stringify({
      event_type: "trade-approved",
      client_payload: {
        season, period,
        trades: trades.map((t) => ({
          id: t.id, from: t.from_team, to: t.to_team, acceptedAt: t.responded_at,
          ...(t.considerations ? { considerations: t.considerations } : {}),
          ...sides(t, items.filter((i) => i.trade_id === t.id)),
        })),
      },
    }),
  });
  const published = dispatch.status === 204;
  if (published)
    await env.DB.prepare("UPDATE trades SET published = 1 WHERE status = 'ACCEPTED' AND season = ? AND period = ?").bind(season, period).run();
  return { published, count: trades.length };
}

// Any authenticated GM can ask for the accepted trades to be sent to the league record again (the trade page offers
// this when an accepted trade hasn't shown up in the public trade log).
async function republish(env, ctx) {
  const { published, count } = await publishAccepted(env, ctx.season, ctx.period);
  if (!published) throw new HttpError(502, "Could not reach the league record; try again in a minute");
  return { ok: true, count };
}
