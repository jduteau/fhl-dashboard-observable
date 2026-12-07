// Run with: node --test .github/scripts/test/player-info-lib.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendPlayers, setHockeyDbId, setNhlTeams, upsertMultipleTeams } from "../player-info-lib.mjs";

const HEADER = "ID,Name,BirthDate,Pos,NHL,HockeyDB,PuckPedia";
const file = (...lines) => lines.join("\n"); // no trailing newline, like the real file

test("appendPlayers: new rows go at the end in column order; the file's layout is kept", () => {
  const text = file(HEADER, "a01,Ann One,2000-01-01,C,ANA,111,ann-one");
  const out = appendPlayers(text, [{ ID: "b01", Name: "Bob Two", BirthDate: "1999-02-02", Pos: "D", NHL: "BOS", HockeyDB: "", PuckPedia: "bob-two" }]);
  assert.equal(out, file(HEADER, "a01,Ann One,2000-01-01,C,ANA,111,ann-one", "b01,Bob Two,1999-02-02,D,BOS,,bob-two"));
  assert.equal(out.endsWith("\n"), false); // still no trailing newline
  assert.equal(appendPlayers(text, []), text);
});

test("appendPlayers: CRLF files get CRLF rows, and a name with a comma or quote stays one field", () => {
  const text = [HEADER, "a01,Ann One,2000-01-01,C,ANA,111,ann-one"].join("\r\n");
  const out = appendPlayers(text, [{ ID: "c01", Name: 'Cal "Tank" Smith, Jr.', BirthDate: "1990-03-03", Pos: "G", NHL: "CHI", HockeyDB: "9", PuckPedia: "cal" }]);
  assert.equal(out, text + '\r\nc01,"Cal ""Tank"" Smith, Jr.",1990-03-03,G,CHI,9,cal');
});

test("setHockeyDbId: fills an empty HockeyDB on the right row and touches nothing else", () => {
  const text = file(HEADER, "a01,Ann One,2000-01-01,C,ANA,,ann-one", "a011,Other,2000-01-01,C,ANA,,other", "b01,Bob Two,1999-02-02,D,BOS,222,bob-two");
  assert.equal(setHockeyDbId(text, "a01", "555"), file(HEADER, "a01,Ann One,2000-01-01,C,ANA,555,ann-one", "a011,Other,2000-01-01,C,ANA,,other", "b01,Bob Two,1999-02-02,D,BOS,222,bob-two"));
});

test("setHockeyDbId: an existing id is never overwritten, an unknown player changes nothing", () => {
  const text = file(HEADER, "b01,Bob Two,1999-02-02,D,BOS,222,bob-two");
  assert.equal(setHockeyDbId(text, "b01", "999"), text);
  assert.equal(setHockeyDbId(text, "zzz", "999"), text);
});

test("setHockeyDbId: ids with regex characters are matched literally; BOM, CRLF and quoted names survive", () => {
  const text = ["﻿" + HEADER, 'a.b+01,"Smith, Jr.",2000-01-01,C,ANA,,x', "axb01,Decoy,2000-01-01,C,ANA,,y"].join("\r\n");
  const out = setHockeyDbId(text, "a.b+01", "42");
  assert.equal(out, ["﻿" + HEADER, 'a.b+01,"Smith, Jr.",2000-01-01,C,ANA,42,x', "axb01,Decoy,2000-01-01,C,ANA,,y"].join("\r\n"));
});

test("setHockeyDbId: a file with no HockeyDB column is left alone", () => {
  const text = file("ID,Name", "a01,Ann");
  assert.equal(setHockeyDbId(text, "a01", "1"), text);
});

test("setNhlTeams: changes only differing teams on the right rows, reports them, keeps layout", () => {
  const text = ["﻿" + HEADER, 'a01,"Smith, Jr.",2000-01-01,C,ANA,,x', "b01,Bob Two,1999-02-02,D,BOS,222,bob", "c01,Cy,1999-02-02,D,TOR,,c"].join("\r\n");
  const { text: out, changes } = setNhlTeams(text, { a01: "SEA", b01: "BOS", zzz: "VAN", c01: "" });
  assert.equal(out, ["﻿" + HEADER, 'a01,"Smith, Jr.",2000-01-01,C,SEA,,x', "b01,Bob Two,1999-02-02,D,BOS,222,bob", "c01,Cy,1999-02-02,D,TOR,,c"].join("\r\n"));
  assert.deepEqual(changes, [{ id: "a01", from: "ANA", to: "SEA" }]);
  assert.equal(setNhlTeams("ID,Name\na01,Ann", { a01: "SEA" }).text, "ID,Name\na01,Ann");
});

test("upsertMultipleTeams: updates a changed marker, appends new players, creates the header for an empty file", () => {
  const text = "PLAYERS,TEAM\na01,2TM\nb01,2TM";
  assert.equal(upsertMultipleTeams(text, { a01: "3TM", c01: "2TM" }), "PLAYERS,TEAM\na01,3TM\nb01,2TM\nc01,2TM");
  assert.equal(upsertMultipleTeams(text, { b01: "2TM" }), text);
  assert.equal(upsertMultipleTeams("", { a01: "2TM" }), "PLAYERS,TEAM\na01,2TM");
});
