// Run with: node --test test/trades-component.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {deadlineNotice} from "../src/components/trades.js";
import { applyAgreedTrades, agreedTrades, nextPeriodOf, evaluateTrade, pendingSizeProblems } from "../src/components/trades.js";
const row = (id, Position = "F", Reserve = "", Salary = 1) => ({ PLAYER_ID: id, Position, Reserve, Salary });
const base = { ANA: [row("a1", "D", "", 5), row("a2", "F", "R", 3)], BOS: [row("b1", "G", "", 2)], CAR: [row("c1", "F", "", 4)] };
const pk = { ANA: [{ PICK: "ANA1", DraftSeason: "2026-27" }], BOS: [], CAR: [] };
const T = (n, from, to, give, get) => ({ id: String(n), acceptedAt: `2026-11-19T10:00:0${n}Z`, from, to, give, get });
const side = (players = [], picks = []) => ({ players: players.map((id) => ({ id, name: id })), picks });
const run = (trades) => applyAgreedTrades({ abbrs: ["ANA", "BOS", "CAR"], rosterOf: (a) => base[a], picksOf: (a) => pk[a], trades });

test("moves players and picks, tags them, tracks salary, leaves inputs alone", () => {
  const r = run([T(1, "ANA", "BOS", side(["a1"], [{ pick: "ANA1", season: "2026-27" }]), side(["b1"]))]);
  assert.deepEqual(r.roster.get("ANA").map((p) => p.PLAYER_ID), ["a2", "b1"]); // a1 (D) left, b1 (G) came; F reserve sorts before G
  assert.equal(r.roster.get("ANA").length, 2);
  assert.ok(r.roster.get("ANA").find((p) => p.PLAYER_ID === "b1" && p.Acquired === "from BOS"));
  assert.ok(r.roster.get("BOS").find((p) => p.PLAYER_ID === "a1" && p.Acquired === "from ANA"));
  assert.deepEqual(r.picks.get("BOS"), [{ PICK: "ANA1", DraftSeason: "2026-27", Acquired: "from ANA" }]);
  assert.equal(r.picks.get("ANA").length, 0);
  assert.equal(r.salaryDelta.get("ANA"), -5 + 2);
  assert.equal(r.salaryDelta.get("BOS"), 5 - 2);
  assert.equal(base.ANA.length, 2); assert.equal(pk.ANA.length, 1); // inputs untouched
});
test("a chain replays in order; an acquired player can be sent on", () => {
  const r = run([T(2, "BOS", "CAR", side(["a1"]), side(["c1"])), T(1, "ANA", "BOS", side(["a1"]), side())]);
  assert.ok(r.roster.get("CAR").find((p) => p.PLAYER_ID === "a1" && p.Acquired === "from BOS"));
  assert.ok(r.roster.get("BOS").find((p) => p.PLAYER_ID === "c1" && p.Acquired === "from CAR"));
  assert.equal(r.roster.get("ANA").some((p) => p.PLAYER_ID === "a1"), false);
});
test("stale trade data is ignored rather than inventing players", () => {
  const r = run([T(1, "ANA", "BOS", side(["ghost"]), side())]);
  assert.equal(r.roster.get("BOS").length, 1);
});
test("sorted D, F, G with reserves last; agreedTrades / nextPeriodOf", () => {
  const r = run([T(1, "BOS", "ANA", side(["b1"]), side())]);
  assert.deepEqual(r.roster.get("ANA").map((p) => p.PLAYER_ID), ["a1", "a2", "b1"]); // D, F(reserve), G
  const td = { data: { s: [{ period: 8 }, { period: 8, skipped: "x" }, { period: 7 }] } };
  assert.equal(agreedTrades(td, "s", 8).length, 1);
  assert.equal(nextPeriodOf({ latestPeriod: 7, latestRosterPeriod: 7 }), 8);
  assert.equal(nextPeriodOf({ latestPeriod: 7, latestRosterPeriod: 8 }), 9); // period 8 is materialized but has no stats yet
});

test("evaluateTrade: the budget runs over the periods left in the season (25 in all)", () => {
  const team = (ABBR) => ({ ABBR, CASH: 500, LatestSalary: 500 }); // 500/25 = $20 a period
  const run = (tisd) => evaluateTrade({ tisd, team1: team("ANA"), team2: team("BOS"), roster1: [{}], roster2: [{}], out1: [], out2: [] });
  assert.equal(run({ lastPeriodNum: 5 }).budget1, 500 - 20 * (25 - 5)); // 100
  assert.equal(run({ lastPeriodNum: 24 }).budget1, 500 - 20 * (25 - 24)); // one period left
});

test("the deadline notice names the day and the closing time, then says it has passed", () => {
  const opts = {locale: "en-US", timeZone: "America/Toronto"};
  assert.equal(deadlineNotice("", opts), null);
  const open = deadlineNotice("2027-03-06", {...opts, now: new Date("2027-03-07T04:29:00Z")});
  assert.match(open, /Saturday, March 6, 2027\. Trading closes Mar 6.*11:30\sPM EST/);
  assert.match(deadlineNotice("2027-03-06", {...opts, now: new Date("2027-03-07T04:30:00Z")}), /March 6, 2027\) has passed/);
});

test("evaluateTrade: a roster outside the limits is a warning that says what the team must do", () => {
  const team = (ABBR) => ({ ABBR, CASH: 1000, LatestSalary: 325 });
  const roster = (n) => Array.from({ length: n }, () => ({}));
  const ev = evaluateTrade({ tisd: { lastPeriodNum: 10 }, period: 11, team1: team("ANA"), team2: team("BOS"), roster1: roster(38), roster2: roster(18), out1: [], out2: [] });
  assert.deepEqual(ev.sizeWarnings, [
    "ANA would have 38 players (must be 20-36). ANA must waive 2 before period 11 starts or this trade won't happen.",
    "BOS would have 18 players (must be 20-36). BOS must add 2 before period 11 starts or this trade won't happen.",
  ]);
});

test("pendingSizeProblems: flags agreed trades that don't fit yet, in the order materialize applies them", () => {
  const t = (id, at, give, get) => ({ id, from: "ANA", to: "BOS", acceptedAt: at, give: { players: Array(give).fill({}) }, get: { players: Array(get).fill({}) } });
  const sizes = { ANA: 35, BOS: 28 };
  const run = (trades, s = sizes) => pendingSizeProblems({ trades, sizeOf: (a) => s[a], period: 11 });
  const big = t("a", "2026-12-01", 0, 3); // ANA 38
  assert.match(run([big]).get("a"), /ANA would have 38 players .* before period 11 starts/);
  assert.equal(run([big], { ANA: 33, BOS: 28 }).size, 0); // once the two waivers are recorded
  // 2 over, then a later trade brings ANA back down: neither is flagged
  assert.equal(run([t("a", "2026-12-01", 0, 3), t("d", "2026-12-04", 2, 0)]).size, 0);
  // the trade that doesn't fit doesn't count against the later one; one that does fit does
  assert.deepEqual([...run([t("b", "2026-12-02", 0, 1), big]).keys()], ["a"]);
  assert.deepEqual([...run([t("b", "2026-12-02", 0, 1), t("c", "2026-12-03", 0, 1)]).keys()], ["c"]);
  assert.equal(run([{ ...big, appliedAt: "x" }]).size, 0);
});
