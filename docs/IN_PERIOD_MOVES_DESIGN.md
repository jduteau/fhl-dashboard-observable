# Design: in-period roster moves (lock at NHL puck drop)

Status: **proposed, not implemented.** Written 2026-11-30.

## Goal

Today lineup moves for the next period must be in before the period ends (effectively Sunday night). Instead, let a GM
swap active and reserve players **during the current period**, up to the moment a given player's NHL team plays its
first game of the period. After that the player is locked in whatever status he had (active or reserve). The lineup must
be valid (exactly 20 active, 6-7 D, 2 G) at all times.

### Scope

In:
- Active <-> reserve swaps on the current period's roster.
- Per-player lock at his NHL team's first puck drop of the period.
- Daily refresh of each player's NHL team, with a traded-player safeguard.

Out (unchanged):
- Trades and free-agent / waiver transactions still take effect next period only.
- No injured-player exception (none exists today).
- Automating period start (separate change; see "Dependencies").

## Why this is safe: the key invariant

Period stats are `stats(N) - stats(N-1)`, differences of cumulative daily snapshots (`getStatsForPeriod` in
`src/components/loadfiles.js`). Everything a player does in a period is credited to whoever has him **active in the
final lineup**. So a swap is harmless as long as the player has not yet played in the period: the status he plays under
is the status he ends the period with. Locking at first puck drop preserves the invariant. Anything that breaks it (a
player who already has stats this period being swapped) must be locked.

## Current state (relevant facts)

- Stats are scraped once daily (13:00 UTC), so GP from stats lags up to a day. It cannot drive the lock; it is only a
  cross-check.
- Roster moves go Browser -> Worker (`worker/index.js`, endpoint `/`) -> `roster-moves` dispatch -> `apply-moves.mjs`
  -> `moves/moves_pNN.json`. Nothing edits a roster file mid-period. The commissioner's manual "materialize" run writes
  `rosters/rosters_p(NN+1).csv` from the stored moves, trades and transactions.
- Moves are stored as promote/demote **diffs** against the latest roster.
- `player_info.csv` has an `NHL` column, set when a player is added and not refreshed afterwards.
  `FHLScripts/src/nhlRoster.ts` already fetches all 32 NHL rosters (`api-web.nhle.com/v1/roster/{team}/{season}`).
- Periods are in `periods.csv` (`period,start,end`, Monday boundaries). The final stats drop happens on the period's
  last day at 13:00 UTC, before that day's games, so games on the boundary Monday count in the new period.
- "Current period" for lineups = `latestRosterPeriod` (newest roster file). Moves currently target `latestRosterPeriod+1`.

## Design

### 1. Lock rule (`src/components/playerLock.js`, new, shared by Worker/site/scripts)

A player is **locked** for the current period if any of:

1. **Team has played:** his current NHL team has a game this period whose `startTimeUTC <= now`.
2. **Traded since period start:** his NHL team now differs from the period-start snapshot (see 3) **and** we cannot
   prove he has played zero games. Conservative: treat as locked.
3. **Has stats:** GP delta in the latest stats snapshot for the period is > 0 (covers anything the lag misses for
   players already known to have played; the traded case above covers the rest).

Everything else is **unlocked**. Pure function, signature roughly
`isLocked({player, schedule, periodStartTeam, gpDelta, now}) -> {locked, reason}`, with `reason` one of
`played`, `traded`, `has-stats`, or null. Reasons are shown in the UI.

Why the trade case matters: player plays Monday for team X, traded Tuesday to team Y (no game yet). Y's schedule says
unlocked, but his Monday stats would be credited to whoever is active at period end. The period-start team snapshot
catches this without per-player lookups.

### 2. Schedule data

- New workflow (daily cron + manual): fetch each NHL team's schedule from
  `api-web.nhle.com/v1/club-schedule-season/{team}/now`, write
  `src/data/static/<season>/schedule.json`: `{ "<TEAM>": ["2026-10-12T23:00:00Z", ...] }` limited to games in the
  current period (plus the next, for lookahead). Commit; Deploy rebuilds.
- Daily refresh picks up postponements and reschedules.
- The Worker reads `schedule.json` through the existing GitHub-reading code in `worker/lib.js` (cache briefly). For a
  swap involving a player whose team plays today, it may additionally fetch that one team's live schedule to avoid a
  stale file at the margin.
- The browser reads `schedule.json` as a normal static file and evaluates `isLocked` against `Date.now()`, so lock icons
  appear on time with **no redeploy**. The Worker is the only enforcer; the UI is advisory.

### 3. NHL-team refresh

- New daily workflow step (after Read Stats): reuse the `nhlRoster.ts` sweep (32 requests) to map each player to his
  current NHL team and write it to `NHL` in `player_info.csv`. Match on NHL id / name + birth date, as the existing
  index does. Players not found keep their old value.
- This handles 2TM/3TM players (hockey-reference's `team` column) without per-player lookups: the roster sweep says
  where he is now.
- On materialize of period N (and on each daily run before the period's first game), write a **period-start snapshot**
  (`period_teams_pNN.csv`: `ID,NHL`) so rule 2 can compare. Snapshot is taken once and never overwritten for the period.

### 4. Worker: swap endpoint

- New endpoint (or a `current: true` mode on `/`): GM submits `{season, period, team, password, promote[], demote[]}`
  for the **current** period.
- Checks, in order:
  1. Auth (existing password + lockout logic).
  2. Period is the current one and has been materialized.
  3. Every player named is on the GM's current roster.
  4. Every player named is **unlocked** per `isLocked`, evaluated now with the Worker's clock.
  5. The resulting lineup is valid (20 active, 6-7 D, 2 G; shared rules in `src/components/leagueRules.js`).
  Locked players that are not named are untouched.
- **Race with GitHub Actions:** a submission at 6:59pm may run its workflow at 7:03pm, after puck drop. The Worker
  decides at request time and stamps `submittedAt`; the workflow must not re-reject on its own clock. It may re-check
  using `submittedAt`, and still re-validates roster membership and lineup validity.
- Dispatch a new `current-moves` event (or extend `roster-moves`) with the payload and `submittedAt`.

### 5. Applying the swap

- `apply-moves.mjs` (or a new script) edits the `RESERVE` column of `rosters/rosters_pNN.csv` for that team and commits.
- Reuse Apply Roster Moves' concurrency pattern: one concurrency group per dispatch, redo-on-rejected-push (up to 8
  attempts), so simultaneous GMs never lose a swap. It touches a team's rows only; conflicts are rare but the redo
  logic keeps it safe.

### 6. Interaction with next-period moves

A mid-period swap changes the baseline that the stored next-period diffs (`moves_pNN+1.json`) were computed against; a
stored "promote X" may fail at materialize if X is already active.

Choose one at implementation time:
- **A (recommended):** store the next-period submission as a **full target lineup** (list of active ids) and validate
  against the roster at materialize. Diffs derive from it. Robust to baseline changes.
- **B:** keep diffs and, when a current-period swap is applied, rewrite that team's pending next-period diff so it stays
  consistent.

Migration for A: existing `moves_pNN.json` files stay readable (diff form); new submissions write the new form; the
loader and `apply-moves.mjs` accept both.

### 7. UI (Roster page, `src/Roster.md`)

- The **Current Roster** tab becomes editable for the current season: reserve checkbox per player, as on the Next
  Period tab, with Submit.
- Locked players: checkbox disabled, greyed, tooltip/label with the reason ("played Mon", "traded, locked", "has
  stats"). A small "locks at 7:00 pm ET" hint on unlocked players whose team plays today.
- Live lineup counter (active, D, G) with the same validity message as today; Submit disabled while invalid.
- The page recomputes lock state on a timer so a lock appearing while the page is open is reflected.
- Next Period tab unchanged in behavior (trades/transactions/lineup for next period).

## Failure modes and decisions

- **Postponed / rescheduled game:** the daily schedule refresh fixes it; a postponed game that has not started does not
  lock. Live check in the Worker covers same-day changes.
- **Clock skew:** the Worker's clock is authoritative. The UI may show a player unlocked a few seconds after the Worker
  would reject; the Worker returns a clear "player locked" error naming the player.
- **Stale NHL team:** a player's team changes between daily refreshes. Rule 2 (period-start snapshot comparison) only
  helps once a refresh has run. Accept the window; consider a second daily refresh near typical trade-deadline hours if
  it matters in practice.
- **Player with no schedule entry** (data gap): treat as **locked** (fail closed) and log.
- **Roster not yet materialized when games start:** the lock window assumes the period's roster file exists. See below.

## Dependencies and sequencing

- **Period start is still manual.** If the commissioner materializes late on a Monday, games can be played before the
  new roster file exists. Until period start is automated (separate change), materialize before the first Monday game.
  Documented in the README task table when this ships.
- Worker deploy is manual (`cd worker && npx wrangler deploy`); the schedule and team-refresh workflows deploy with the
  repo.

## Implementation order

1. `src/components/playerLock.js` + unit tests (fixtures for: team played, not yet played, traded, has-stats,
   missing schedule, timezone/DST boundary).
2. NHL-team refresh script + workflow step + period-start snapshot, with tests using `stub-fetch.mjs`.
3. Schedule fetch script + workflow + `schedule.json`.
4. Worker endpoint + tests (locked player rejected, invalid lineup rejected, stamp passed through).
5. Apply script changes (edit current roster reserve flags) + concurrency in the workflow + tests.
6. Next-period storage change (option A) + loader/`apply-moves.mjs` back-compat.
7. Roster page UI.
8. Update `docs/ARCHITECTURE.md` (endpoint table, workflow table, data sources) and the README task table.

## Estimate

Roughly one focused day per two to three steps; the lock library and refresh are the foundation and the only parts
that need real-world data validation (run the NHL sweep and schedule fetch against live data before wiring the Worker).
