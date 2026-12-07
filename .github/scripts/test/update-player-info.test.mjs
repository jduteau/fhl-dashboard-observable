// Run with: node --test .github/scripts/test/update-player-info.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const script = new URL("../update-player-info.mjs", import.meta.url).pathname;

test("a row without a HockeyDB id is left alone, with no network calls", () => {
  const dir = mkdtempSync(join(tmpdir(), "playerinfo-"));
  const season = join(dir, "src/data/static/2026-27");
  mkdirSync(join(season, "stats"), { recursive: true });
  const info = "ID,Name,BirthDate,Pos,NHL,HockeyDB,PuckPedia\nsmithjo01,Joe Smith,2005-01-02,D,TOR,,joe-smith";
  writeFileSync(join(season, "player_info.csv"), info);
  writeFileSync(join(season, "stats/stats_p01.csv"), "hockeyRef,team,pos\nsmithjo01,TOR,D\n");
  const noNetwork = "data:text/javascript,globalThis.fetch=async(u)=>{console.log('FETCH',u);process.exit(2)}";
  const r = spawnSync("node", ["--import", noNetwork, script, "2026-27"], { cwd: dir, encoding: "utf-8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /nothing to do/);
  assert.equal(readFileSync(join(season, "player_info.csv"), "utf-8"), info);
});

test("teams: the stats file overwrites player_info; xTM is resolved from the NHL rosters, unresolvable xTM is left alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "playerinfo-"));
  const season = join(dir, "src/data/static/2026-27");
  mkdirSync(join(season, "stats"), { recursive: true });
  const header = "ID,Name,BirthDate,Pos,NHL,HockeyDB,PuckPedia";
  writeFileSync(join(season, "player_info.csv"), [header,
    "aaaaaaa01,Ann Able,2000-01-01,C,TOR,,ann-able",
    "bbbbbbb01,Bob Baker,2000-01-02,D,TOR,,bob-baker",
    "ccccccc01,Cy Cole,2000-01-03,D,TOR,,cy-cole",
    "ddddddd01,Dan Dee,2000-01-04,D,TOR,,dan-dee"].join("\n"));
  writeFileSync(join(season, "stats/stats_p01.csv"), "hockeyRef,team,pos\naaaaaaa01,BOS,C\nbbbbbbb01,2TM,D\nccccccc01,3TM,D\nddddddd01,TOR,D\n");
  const player = (first, last, birthDate) => ({ id: 1, firstName: { default: first }, lastName: { default: last }, birthDate });
  const pages = { "https://api-web.nhle.com/v1/roster/SEA/20262027": { body: JSON.stringify({ forwards: [player("Bob", "Baker", "2000-01-02")] }) } };
  const stub = new URL("./stub-fetch.mjs", import.meta.url).pathname;
  const r = spawnSync("node", ["--import", stub, script, "2026-27"], { cwd: dir, encoding: "utf-8", env: { ...process.env, STUB_PAGES: JSON.stringify(pages) } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(season, "player_info.csv"), "utf-8"), [header,
    "aaaaaaa01,Ann Able,2000-01-01,C,BOS,,ann-able",
    "bbbbbbb01,Bob Baker,2000-01-02,D,SEA,,bob-baker",
    "ccccccc01,Cy Cole,2000-01-03,D,TOR,,cy-cole",
    "ddddddd01,Dan Dee,2000-01-04,D,TOR,,dan-dee"].join("\n"));
  // Bob was resolved, so he is recorded; Cy was not
  assert.equal(readFileSync(join(season, "player_multiple_teams.csv"), "utf-8"), "PLAYERS,TEAM\nbbbbbbb01,2TM");
});

test("teams: a player already recorded for the same xTM marker is not looked up again, but a changed marker is", () => {
  const dir = mkdtempSync(join(tmpdir(), "playerinfo-"));
  const season = join(dir, "src/data/static/2026-27");
  mkdirSync(join(season, "stats"), { recursive: true });
  const header = "ID,Name,BirthDate,Pos,NHL,HockeyDB,PuckPedia";
  const info = [header, "bbbbbbb01,Bob Baker,2000-01-02,D,SEA,,bob-baker", "ccccccc01,Cy Cole,2000-01-03,D,VAN,,cy-cole"].join("\n");
  writeFileSync(join(season, "player_info.csv"), info);
  writeFileSync(join(season, "player_multiple_teams.csv"), "PLAYERS,TEAM\nbbbbbbb01,2TM\nccccccc01,2TM");
  const stats = (cy) => `hockeyRef,team,pos\nbbbbbbb01,2TM,D\nccccccc01,${cy},D\n`;
  const run = (pages) => spawnSync("node", ["--import", new URL("./stub-fetch.mjs", import.meta.url).pathname, script, "2026-27"],
    { cwd: dir, encoding: "utf-8", env: { ...process.env, STUB_PAGES: JSON.stringify(pages) } });
  writeFileSync(join(season, "stats/stats_p01.csv"), stats("2TM"));
  const r1 = run({});
  assert.match(r1.stdout, /nothing to do/, r1.stdout + r1.stderr);
  writeFileSync(join(season, "stats/stats_p01.csv"), stats("3TM"));
  const player = { id: 2, firstName: { default: "Cy" }, lastName: { default: "Cole" }, birthDate: "2000-01-03" };
  const r2 = run({ "https://api-web.nhle.com/v1/roster/CGY/20262027": { body: JSON.stringify({ defensemen: [player] }) } });
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  assert.match(readFileSync(join(season, "player_info.csv"), "utf-8"), /ccccccc01,Cy Cole,2000-01-03,D,CGY,/);
  assert.equal(readFileSync(join(season, "player_multiple_teams.csv"), "utf-8"), "PLAYERS,TEAM\nbbbbbbb01,2TM\nccccccc01,3TM");
});
