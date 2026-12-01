// Decides whether the scheduled Apply Roster Moves run should start a new period (materialize) right now.
// Due when the period after the newest roster file (the one `apply-moves.mjs materialize` would write) has a start date
// of today (UTC) or earlier. Once its roster exists it is no longer due, so the schedule can fire several times a day and
// only the first run does anything; a manual run beforehand also makes the schedule skip. A period that is already
// materialized is never rebuilt by the schedule (re-running materialize by hand still regenerates it).
// Usage: node due-period.mjs   (reads src/data/static; $TODAY=YYYY-MM-DD overrides the date, for tests)
// Output (GITHUB_OUTPUT): due=true|false, season, period
import { readFileSync, appendFileSync, readdirSync, existsSync } from "fs";
import { csvParse } from "../../src/components/csv.js";

const root = "src/data/static";
const parseCsv = (path) => csvParse(readFileSync(path, "utf-8"));
const pad = (n) => String(n).padStart(2, "0");

const season = parseCsv(`${root}/seasons.csv`).find((s) => s.current === "true")?.season;
if (!season) throw new Error("No current season found in seasons.csv");
const today = process.env.TODAY || new Date().toISOString().slice(0, 10);

const rosterDir = `${root}/${season}/rosters`;
const rosterPeriods = existsSync(rosterDir)
  ? readdirSync(rosterDir).map((f) => /^rosters_p(\d+)\.csv$/.exec(f)?.[1]).filter(Boolean).map(Number)
  : [];

let due = false;
let period = "";
if (!rosterPeriods.length) {
  console.log(`${season} has no roster yet (the first period is created by hand); nothing to do.`);
} else {
  const next = Math.max(...rosterPeriods) + 1;
  const row = parseCsv(`${root}/${season}/periods.csv`).find((p) => Number(p.period) === next);
  if (!row) console.log(`${season} has no period ${next}; nothing to do.`);
  else if (row.start > today) console.log(`Period ${pad(next)} starts ${row.start}, not yet (today is ${today}); nothing to do.`);
  else { due = true; period = pad(next); console.log(`Period ${period} (starts ${row.start}) has no roster: starting it.`); }
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${due}\nseason=${season}\nperiod=${period}\n`);
