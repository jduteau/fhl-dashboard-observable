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
