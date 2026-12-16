// The rules a trade must meet, shared by everything that checks one: the Worker (when a GM proposes or accepts) and the
// roster script (when the agreed trades are applied to the next period's roster). Pure functions and constants, so both
// can import them.
import { MIN_ROSTER, MAX_ROSTER } from "./leagueRules.js";

// ---- Identifier formats ----
export const TEAM = /^[A-Z]{2,4}$/; // ANA
export const PLAYER = /^[\w.'-]{1,20}$/; // berglja01
export const PICK = /^[A-Z]{2,4}\d{1,2}$/; // ANA1: the team's pick in round 1
export const SEASON = /^\d{4}-\d{2}$/; // 2026-27
export const TRADE_ID = /^[0-9a-f-]{36}$/; // a UUID

// ---- Trade deadline ----

// seasons.csv `tradeDeadline` (YYYY-MM-DD, blank = none) is the last day trades can be made. It ends when a lineup-moves
// day does: 04:30 UTC the next morning (Sunday night ET). From then on no trade can be proposed or accepted, and offers
// still open are expired. Returns that instant as a Date, or null when the season has no deadline.
export function tradeCutoff(deadline) {
  if (!deadline) return null;
  const day = new Date(`${deadline}T04:30:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== deadline)
    throw new Error(`Invalid tradeDeadline "${deadline}" in seasons.csv (expected YYYY-MM-DD)`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day;
}

export const tradingClosed = (deadline, now = new Date()) => {
  const cutoff = tradeCutoff(deadline);
  return cutoff !== null && now >= cutoff;
};

// Why a trade cannot happen right now, as a sentence, or null if it can.
//   legs:  [{giver, receiver, players: [playerId], picks: [{season, pick}]}]: what each side sends (the first leg's
//          giver and receiver are the two teams in the trade)
//   state: {playerOwner(id) -> abbr or undefined, pickOwner(season, pick) -> abbr or undefined, size(abbr) -> number}
//          as things stand: who owns each player and pick, and how many players each team has
// Each side must own what it gives (a pick must also exist), and both teams must end up with between MIN_ROSTER and
// MAX_ROSTER players. Pass {rosterSize: false} to leave the sizes out: a GM may force a trade through that only works once
// waivers or signings are recorded. Ownership is always checked, and the check when the period's roster is built is strict.
export function tradeProblem(legs, state, { rosterSize = true } = {}) {
  const delta = new Map();
  for (const { giver, receiver, players, picks } of legs) {
    for (const id of players) {
      if (state.playerOwner(id) !== giver) return `${id} is not on ${giver}'s roster`;
      delta.set(giver, (delta.get(giver) ?? 0) - 1);
      delta.set(receiver, (delta.get(receiver) ?? 0) + 1);
    }
    for (const { season, pick } of picks) {
      const owner = state.pickOwner(season, pick);
      if (owner === undefined) return `Pick ${pick} (${season}) does not exist`;
      if (owner !== giver) return `${giver} does not own ${pick} (${season})`;
    }
  }
  if (!rosterSize) return null;
  for (const team of [legs[0].giver, legs[0].receiver]) {
    const size = state.size(team) + (delta.get(team) ?? 0);
    if (size < MIN_ROSTER || size > MAX_ROSTER)
      return `${team} would have ${size} players after this trade (must be ${MIN_ROSTER}-${MAX_ROSTER})`;
  }
  return null;
}

// ---- Which of a period's agreed trades happen ----

// Roster sizes are judged on where each team ends up after ALL of the period's trades, so a team can go 2 over in one
// trade and come back down in a later one. If a team still ends outside the limits, the newest trade that pushed it that
// way is left out (then the next newest, until everyone fits), and a trade left out is put back if it fits after all.
//   trades:  [{id, from, to, acceptedAt, give: {players}, get: {players}}]
//   sizeOf:  abbr -> players before any of these trades
//   problem: (trade, earlier trades that happen) -> why it can't happen for a reason other than size (ownership), or null
// Returns {applied: the trades that happen, oldest first, skipped: Map(id -> reason)}.
export function settleTrades(trades, { sizeOf, problem = () => null }) {
  const ordered = [...trades].sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt) || a.id.localeCompare(b.id));
  const net = (t, team) => ((t.get?.players?.length ?? 0) - (t.give?.players?.length ?? 0)) * (team === t.from ? 1 : -1);
  const run = (candidates) => {
    const applied = [], failed = new Map(), sizes = new Map();
    for (const t of candidates) {
      const why = problem(t, applied);
      if (why) { failed.set(t.id, why); continue; }
      applied.push(t);
      for (const team of [t.from, t.to]) sizes.set(team, (sizes.get(team) ?? sizeOf(team)) + net(t, team));
    }
    const outside = [...sizes].filter(([, n]) => n < MIN_ROSTER || n > MAX_ROSTER);
    return { applied, failed, outside };
  };

  let kept = ordered;
  const dropped = new Map(); // trade -> reason
  let result = run(kept);
  while (result.outside.length) {
    const newest = [...result.applied].reverse();
    const pushed = (t) => result.outside.find(([team, n]) => (team === t.from || team === t.to) && (n > MAX_ROSTER ? net(t, team) > 0 : net(t, team) < 0));
    const involved = (t) => result.outside.find(([team]) => team === t.from || team === t.to);
    const out = newest.find(pushed) ?? newest.find(involved);
    const [team, n] = pushed(out) ?? involved(out);
    dropped.set(out, `${team} would have ${n} players after this period's trades (must be ${MIN_ROSTER}-${MAX_ROSTER})`);
    kept = kept.filter((t) => t !== out);
    result = run(kept);
  }
  for (const t of ordered.filter((x) => dropped.has(x))) {
    const candidate = ordered.filter((x) => x === t || kept.includes(x));
    const attempt = run(candidate);
    if (attempt.outside.length || !attempt.applied.includes(t) || !result.applied.every((x) => attempt.applied.includes(x))) continue;
    kept = candidate;
    result = attempt;
    dropped.delete(t);
  }
  const skipped = new Map(result.failed);
  for (const [t, reason] of dropped) skipped.set(t.id, reason);
  return { applied: result.applied, skipped };
}
