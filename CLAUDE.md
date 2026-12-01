# FHL Dashboard: notes for Claude

Fantasy hockey league (FHL) site: Observable Framework static site on GitHub Pages, a Cloudflare Worker for anything
that needs a secret, GitHub Actions that commit data, and **the Git repo as the league database**. Read
`docs/ARCHITECTURE.md` for the full picture (diagrams, endpoint and workflow tables, secrets) before exploring code;
`README.md` has layout and common tasks, `worker/README.md` has Worker setup. `.github/copilot-instructions.md` is
**stale** (2025-26, old shell scripts); don't trust it.

## Working agreements
- **Don't commit or push, and don't offer to.** The user commits their own changes. Instead, flag manual deploy steps
  (e.g. the Worker is deployed by hand: `cd worker && npx wrangler deploy`; it is not deployed by Actions).
- `npm test` must pass (it gates Deploy). It runs `worker/test`, `.github/scripts/test` and `test/`. Add tests with
  every behavior change; scripts are tested by running them against a throwaway league (`cli-scripts.test.mjs`).
- Keep docs current: new workflow/endpoint/data file -> update `docs/ARCHITECTURE.md` (and README task table if a human
  runs it).

## Where things live
- Pages: `src/*.md` (Roster.md has lineup moves). Build-time loaders: `src/data/*.json.js`.
- Data: `src/data/static/<season>/` (`seasons.csv` marks the current season). Per season: `periods.csv`
  (`period,start,end`), `player_info.csv` (has an `NHL` team column), `contracts.csv`, `stats/stats_pNN.csv`,
  `rosters/rosters_pNN.csv` (`ID,ABBR,RESERVE`; `R` = reserve), `moves/`, `trades/`, `transactions/`.
- Shared logic in `src/components/` is imported by the site, the Worker **and** the Action scripts, so it must run
  with no npm install and no `new Function` (use `csv.js`, not d3-dsv, in the Worker/scripts). League rules (20-man
  lineup, 6-7 D, 2 G, roster 20-36, 25 periods) are in `leagueRules.js`.
- Worker: `worker/index.js` (routing, roster moves), `trades.js`, `transactions.js`, `players.js`, `accounts.js`,
  `discord-signings.js` (cron every 10 min), `lib.js` (GitHub access).
- Workflows `.github/workflows/`, scripts `.github/scripts/`. Data-changing workflows commit to `master`; **Deploy**
  rebuilds after them (`workflow_run`) only if tests pass.

## Concepts that are easy to get wrong
- **Stats are cumulative snapshots.** `stats_pNN.csv` is hockey-reference cumulative-to-date, scraped daily 13:00 UTC.
  A period's stats are `stats(N) - stats(N-1)` (`getStatsForPeriod`). On a period's last day the final drop is also
  copied to `stats_p(NN+1)`, which is what "starts" the next period.
- **Two meanings of "current period":** stats-based (`latestPeriod`) vs roster-based (`latestRosterPeriod`, newest
  roster file). Lineups, moves, trades and cash use the roster-based one; GM moves target `latestRosterPeriod + 1`.
- **Roster moves, trades and transactions are stored, not applied**, until *materialize* (`apply-moves.mjs
  materialize`) writes `rosters_p(NN+1).csv`. Moves are promote/demote **diffs** relative to the roster after
  transactions and agreed trades. Materialize is safe to re-run until the period has stats (it regenerates).
- **Automatic period start:** Apply Roster Moves also runs on a schedule (04:30/06:30/08:30 UTC); `due-period.mjs`
  gates it (next period's start date reached and no roster yet). Closing time for next-period moves is therefore
  04:30 UTC on the period's first day (Sunday night ET). Manual run via Actions still works.
- Moves from the Worker go through `repository_dispatch`; Actions runs are not instant (the Worker, not the
  workflow, should decide time-sensitive checks). Concurrent dispatches use per-run concurrency groups plus a
  redo-on-rejected-push loop; keep that pattern for any new data-writing workflow.
- `periods.csv` is hand-maintained and has quirks (a 2027-02-29 end date, two-week periods, period 1 starts on a
  Tuesday). Validate dates before relying on them.

## Planned work
- `docs/IN_PERIOD_MOVES_DESIGN.md`: allow active<->reserve swaps during a period until a player's NHL team's first
  puck drop (schedule feed, daily NHL-team refresh, shared lock library, Worker endpoint, editable Current Roster
  tab). Designed, not implemented.
