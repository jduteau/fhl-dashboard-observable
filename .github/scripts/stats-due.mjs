// Decides whether a scheduled Read Stats run still has work to do. hockey-reference is sometimes late, so the workflow
// runs several times a day until stats_pNN.csv really changes: due until a commit has touched that file since the day's
// first scheduled run (13:00 UTC). On a period's last day an attempt with old stats still commits the new
// stats_p(NN+1).csv, which does not count; the later attempts overwrite both files. Commits from before 13:00 (e.g. a
// late manual run picking up the previous day's stats) don't count either.
// Needs full git history (a shallow clone's only commit appears to add every file).
// Usage: node stats-due.mjs <season> <period>   ($NOW=ISO time overrides the clock, for tests)
// Output (GITHUB_OUTPUT): due=true|false
import { appendFileSync } from "fs";
import { execFileSync } from "child_process";

const [season, period] = process.argv.slice(2);
if (!season || !period) throw new Error("Usage: node stats-due.mjs <season> <period>");

const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
const since = new Date(now);
since.setUTCHours(13, 0, 0, 0);
if (since > now) since.setUTCDate(since.getUTCDate() - 1); // a run delayed past midnight belongs to the day before

const file = `src/data/static/${season}/stats/stats_p${period}.csv`;
const commit = execFileSync("git", ["log", "-1", "--format=%h %cI", `--since=${since.toISOString()}`, "--", file], { encoding: "utf-8" }).trim();

console.log(commit ? `${file} was already updated (${commit}); nothing to do.` : `${file} has not changed since ${since.toISOString()}: reading stats.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${!commit}\n`);
