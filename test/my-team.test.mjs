// Run with: node --test test/my-team.test.mjs
// The "My team" setting: the header script src/js/my-team.js (run against a small stand-in for the browser) and the
// page helpers in src/components/myTeam.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { isMine, defaultTeam, mineClass, myTeam, markRow, markCell, rememberTeam } from "../src/components/myTeam.js";

const source = readFileSync(new URL("../src/js/my-team.js", import.meta.url), "utf-8");
const TEAMS = [
  { abbr: "ANA", name: "ANAHEIM DUCKS", owner: "Owner A", names: ["ANAHEIM DUCKS", "MIGHTY DUCKS"] },
  { abbr: "BOS", name: "BOSTON BRUINS", owner: "Owner B", names: ["BOSTON BRUINS"] },
];

// `stored` pre-fills localStorage; `storageBlocked` makes every storage call throw (as in some private modes)
function browser({ stored, storageBlocked = false, selectAppearsAfter = 0, readyState = "complete" } = {}) {
  const store = new Map(stored ? [["fhl-my-team", stored]] : []);
  const log = { timers: [], listeners: {}, reloads: 0, attrs: {} };
  const options = [];
  const select = {
    value: "",
    appendChild: (o) => options.push(o),
    addEventListener: (type, fn) => { log.listeners[`select:${type}`] = fn; },
  };
  let ticks = 0;
  const blocked = () => { throw new Error("SecurityError"); };
  const localStorage = storageBlocked
    ? { getItem: blocked, setItem: blocked, removeItem: blocked }
    : { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const window = { FHL_TEAMS: TEAMS, localStorage, location: { reload: () => { log.reloads++; } } };
  const document = {
    readyState,
    documentElement: {
      setAttribute: (k, v) => { log.attrs[k] = v; },
      removeAttribute: (k) => { delete log.attrs[k]; },
    },
    getElementById: (id) => (id === "fhl-my-team-select" && ticks >= selectAppearsAfter ? select : null),
    createElement: () => ({}),
    addEventListener: (type, fn) => { log.listeners[type] = fn; },
  };
  const setTimeout = (fn) => { ticks++; log.timers.push(fn); };
  vm.runInNewContext(source, { window, document, setTimeout, console });
  const flush = () => { while (log.timers.length) log.timers.shift()(); };
  const choose = (value) => { select.value = value; log.listeners["select:change"](); };
  return { window, log, store, options, select, flush, choose };
}

test("nothing picked yet: no team, every team offered after a '(none)' choice", () => {
  const b = browser();
  assert.equal(b.window.FHL_MY_TEAM, null);
  assert.deepEqual(b.log.attrs, {});
  assert.deepEqual(b.options.map((o) => [o.value, o.textContent]), [["", "(none)"], ["ANA", "ANA (Owner A)"], ["BOS", "BOS (Owner B)"]]);
  assert.equal(b.select.value, "");
});

test("a remembered team is picked, marked on the page, and shown in the picker", () => {
  const b = browser({ stored: "BOS" });
  assert.equal(b.window.FHL_MY_TEAM, "BOS");
  assert.equal(b.log.attrs["data-my-team"], "BOS");
  assert.equal(b.select.value, "BOS");
});

test("a remembered team that is no longer in the league is ignored", () => {
  const b = browser({ stored: "XYZ" });
  assert.equal(b.window.FHL_MY_TEAM, null);
  assert.equal(b.select.value, "");
});

test("choosing a team remembers it and reloads; choosing (none) forgets it", () => {
  const b = browser();
  b.choose("ANA");
  assert.equal(b.store.get("fhl-my-team"), "ANA");
  assert.equal(b.log.reloads, 1);
  b.choose("");
  assert.equal(b.store.has("fhl-my-team"), false);
  assert.equal(b.log.reloads, 2);
});

test("blocked storage: the site still works, with no team", () => {
  const b = browser({ storageBlocked: true });
  assert.equal(b.window.FHL_MY_TEAM, null);
  b.choose("ANA"); // does not throw
  assert.equal(b.log.reloads, 1);
});

test("the picker is filled once the header exists (it may appear after the script runs)", () => {
  const late = browser({ selectAppearsAfter: 2, stored: "ANA" });
  assert.equal(late.options.length, 0);
  late.flush();
  assert.equal(late.options.length, 3);
  assert.equal(late.select.value, "ANA");
  const loading = browser({ readyState: "loading" });
  assert.equal(loading.options.length, 0);
  loading.log.listeners.DOMContentLoaded();
  assert.equal(loading.options.length, 3);
});

test("logging in sets My team only when none was picked, without reloading", () => {
  const b = browser();
  assert.equal(b.window.fhlRememberMyTeam("ANA"), true);
  assert.equal(b.window.FHL_MY_TEAM, "ANA");
  assert.equal(b.store.get("fhl-my-team"), "ANA");
  assert.equal(b.select.value, "ANA");
  assert.equal(b.window.fhlRememberMyTeam("BOS"), false); // an existing choice is never overridden
  assert.equal(b.window.FHL_MY_TEAM, "ANA");
  assert.equal(b.log.reloads, 0);
  assert.equal(browser().window.fhlRememberMyTeam("XYZ"), false);
});

test("isMine matches the abbreviation and every name the team has had, ignoring case and spaces", () => {
  assert.equal(isMine("ANA", "ANA", TEAMS), true);
  assert.equal(isMine(" ana ", "ANA", TEAMS), true);
  assert.equal(isMine("Anaheim Ducks", "ANA", TEAMS), true);
  assert.equal(isMine("MIGHTY DUCKS", "ANA", TEAMS), true);
  assert.equal(isMine("BOS", "ANA", TEAMS), false);
  assert.equal(isMine("BOSTON BRUINS", "ANA", TEAMS), false);
  assert.equal(isMine("ANA", null, TEAMS), false);
  assert.equal(isMine(null, "ANA", TEAMS), false);
  assert.equal(isMine("", "ANA", TEAMS), false);
  assert.equal(isMine("—", "ANA", TEAMS), false);
});

test("isMine reads a traded draft pick label by who holds it now", () => {
  assert.equal(isMine("BOS(ANA)", "ANA", TEAMS), true);  // BOS's pick, held by ANA
  assert.equal(isMine("ANA(BOS)", "ANA", TEAMS), false); // ANA's pick, traded away
});

test("defaultTeam opens a picker on my team only when it is one of the choices", () => {
  assert.equal(defaultTeam(["ANA", "BOS"], undefined, "BOS"), "BOS");
  assert.equal(defaultTeam(["ANA", "BOS"], "All", "XYZ"), "All");
  assert.equal(defaultTeam(["ANA", "BOS"], undefined, null), undefined);
});

test("mineClass gives the class when any of the values is my team", () => {
  assert.equal(mineClass(["BOS", "ANA"], "fhl-mine-card", "ANA", TEAMS), "fhl-mine-card");
  assert.equal(mineClass("ANA", undefined, "ANA", TEAMS), "fhl-mine-row");
  assert.equal(mineClass(["BOS", undefined], "fhl-mine-card", "ANA", TEAMS), "");
});

test("in the browser: table formats wrap only my team's values, and the helpers read the header's setting", () => {
  const made = [];
  globalThis.window = { FHL_MY_TEAM: "ANA", FHL_TEAMS: TEAMS, fhlRememberMyTeam: (abbr) => abbr === "BOS" };
  globalThis.document = { createElement: (tag) => { const el = { tag }; made.push(el); return el; } };
  try {
    assert.equal(myTeam(), "ANA");
    assert.equal(markRow("BOS"), "BOS");
    assert.equal(markRow(undefined), undefined);
    assert.deepEqual(markRow("ANAHEIM DUCKS"), { tag: "span", className: "fhl-mine-row", textContent: "ANAHEIM DUCKS" });
    assert.deepEqual(markCell("ANA"), { tag: "span", className: "fhl-mine-cell", textContent: "ANA" });
    assert.equal(made.length, 2);
    assert.equal(defaultTeam(["ANA", "BOS"]), "ANA");
    assert.equal(rememberTeam("BOS"), true);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
  assert.equal(myTeam(), null); // outside a browser
  assert.equal(rememberTeam("ANA"), false);
});
