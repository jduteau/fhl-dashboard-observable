// Adds players that appear in a stats download but are missing from
// src/data/static/<season>/player_info.csv, and keeps the NHL column of existing players in step with the stats
// download (the stats file wins). A stats team of "2TM", "3TM" ... (traded during the season) is resolved to the
// player's current club through the NHL rosters; if that fails the player_info team is left as it is. Resolved
// players are noted in player_multiple_teams.csv (PLAYERS,TEAM = the xTM marker), so they are only looked up again
// when the marker changes (2TM -> 3TM).
//
// Usage: node update-player-info.mjs <season> [period]   e.g. 2026-27 07
//   (no period => every stats_pNN.csv of the season is checked)
//
// Designed to be polite, because Hockey-Reference blocks bots and
// high-frequency access:
//   * Does nothing (zero network calls) when no player is missing.
//   * Resolves name / birthdate / team from the NHL's own public API first
//     (no bot protection), so Hockey-Reference is only hit for the leftovers.
//   * Every Hockey-Reference request is spaced 6-10s apart (random
//     jitter; HR's robots.txt asks for >= 3s), goes through one serial queue,
//     and a run is capped at MAX_SITE_REQUESTS requests. Leftovers are simply
//     picked up by the next daily run.
//   * Any 403 / 429 / 503 / challenge page stops all further requests to that
//     site for the run (no retries, no hammering).
//   * Uses a plain identifying User-Agent and does not try to bypass
//     challenges. The script never fails the workflow because of a site block.
//
// PuckPedia blocks scripted access outright, so its slug is derived from the
// name (correct for ~99% of existing rows) and never fetched. HockeyDB blocks
// automated access too, so its id is left blank (a Discord signing records it).
import { readFileSync, writeFileSync, readdirSync, existsSync } from "fs";
import { csvParse } from "../../src/components/csv.js";
import { appendPlayers, setNhlTeams, upsertMultipleTeams } from "./player-info-lib.mjs";

const MAX_SITE_REQUESTS = Number(process.env.MAX_SITE_REQUESTS ?? 40);
const MIN_DELAY_MS = Number(process.env.MIN_DELAY_MS ?? 6000);
const JITTER_MS = Number(process.env.JITTER_MS ?? 4000);
const USER_AGENT =
  process.env.SCRAPER_UA ?? "FHL-Dashboard-PlayerInfo/1.0 (personal fantasy hockey league dashboard; low-volume, 1 request per ~8s)";
const DRY_RUN = process.env.DRY_RUN === "1";

const NHL_TEAMS = [
  "ANA", "BOS", "BUF", "CAR", "CBJ", "CGY", "CHI", "COL", "DAL", "DET", "EDM", "FLA", "LAK", "MIN", "MTL", "NJD",
  "NSH", "NYI", "NYR", "OTT", "PHI", "PIT", "SEA", "SJS", "STL", "TBL", "TOR", "UTA", "VAN", "VGK", "WPG", "WSH",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[player-info]", ...a);

// ---------- CSV helper (quoted fields such as "Smith, Jr." are handled by the shared parser) ----------
const parseCsv = (path) => csvParse(readFileSync(path, "utf-8"));

// ---------- Polite, serial, budgeted fetching for the protected sites ----------
const sites = {}; // host -> {blocked, lastRequest}
let siteRequests = 0;

async function politeGet(url) {
  const host = new URL(url).host;
  const site = (sites[host] ??= { blocked: false, last: 0 });
  if (site.blocked) return null;
  if (siteRequests >= MAX_SITE_REQUESTS) {
    log(`request budget (${MAX_SITE_REQUESTS}) used up; remaining work deferred to the next run`);
    return null;
  }
  const wait = site.last + MIN_DELAY_MS + Math.random() * JITTER_MS - Date.now();
  if (wait > 0) await sleep(wait);
  siteRequests++;
  site.last = Date.now();
  let res;
  try {
    res = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en" },
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    log(`${host}: network error (${e.message}); skipping`);
    return null;
  }
  const body = await res.text();
  const challenged = /cf-browser-verification|Just a moment\.\.\.|captcha|Access Denied/i.test(body.slice(0, 4000));
  if ([403, 429, 503].includes(res.status) || challenged) {
    site.blocked = true;
    log(`${host}: ${res.status}${challenged ? " (challenge page)" : ""} - stopping all requests to this site for this run` +
      (res.headers.get("retry-after") ? ` (Retry-After: ${res.headers.get("retry-after")})` : ""));
    return null;
  }
  if (!res.ok) {
    log(`${host}: HTTP ${res.status} for ${url}`);
    return null;
  }
  return { url: res.url, body };
}

// ---------- NHL API (no bot protection) ----------
const normalize = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");

async function fetchNhlRosters(season) {
  const [start] = season.split("-");
  const seasonStrs = [`${start}${Number(start) + 1}`, `${Number(start) - 1}${start}`]; // current, then previous
  const entries = []; // earlier entries (current season) win
  for (const s of seasonStrs) {
    for (const team of NHL_TEAMS) {
      try {
        const res = await fetch(`https://api-web.nhle.com/v1/roster/${team}/${s}`, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) continue;
        const data = await res.json();
        for (const g of [data.forwards, data.defensemen, data.goalies])
          for (const p of g ?? [])
            entries.push({ id: p.id, first: p.firstName?.default ?? "", last: p.lastName?.default ?? "", birthDate: p.birthDate, team });
      } catch { /* a missing team/season is fine */ }
      await sleep(100);
    }
  }
  const byId = new Map();
  for (const e of entries) if (!byId.has(e.id)) byId.set(e.id, e);
  return [...byId.values()];
}

// Hockey-Reference id = 5 letters of last name + 2 of first name + 2-digit disambiguator.
// Only trusted when the disambiguator is "01" and exactly one roster entry matches.
function matchHockeyRefId(id, roster) {
  const m = id.match(/^([a-z]+?)([a-z]{2})(\d{2})$/);
  if (!m || m[3] !== "01") return null;
  const [, last, first] = m;
  const hits = roster.filter((e) => normalize(e.last).startsWith(last) && normalize(e.first).startsWith(first));
  return hits.length === 1 ? hits[0] : null;
}

// ---------- Hockey-Reference player page (fallback; 1 slow request) ----------
async function fetchHockeyRefPage(id) {
  const res = await politeGet(`https://www.hockey-reference.com/players/${id[0]}/${id}.html`);
  if (!res) return null;
  const name = res.body.match(/<div[^>]*id="meta"[\s\S]*?<h1>\s*<span>([^<]+)<\/span>/)?.[1]?.trim();
  const birthDate = res.body.match(/id="necro-birth"[^>]*data-birth="(\d{4}-\d{2}-\d{2})"/)?.[1];
  return name && birthDate ? { name: decodeHtml(name), birthDate } : null;
}
const decodeHtml = (s) => s.replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"');

// PuckPedia slug: "Marc Del Gaizo" -> "marc-del-gaizo" (not always exact, e.g. "marc-delgaizo"; fix by hand).
const puckPediaSlug = (name) =>
  name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------- main ----------
const [season, periodArg] = process.argv.slice(2);
if (!season) throw new Error("Usage: node update-player-info.mjs <season> [period]");
const seasonDir = `src/data/static/${season}`;
const infoPath = `${seasonDir}/player_info.csv`;
const info = parseCsv(infoPath);
const known = new Set(info.map((p) => p.ID));

const statsFiles = periodArg
  ? [`${seasonDir}/stats/stats_p${periodArg.padStart(2, "0")}.csv`]
  : readdirSync(`${seasonDir}/stats`).filter((f) => /^stats_p\d+\.csv$/.test(f)).sort().map((f) => `${seasonDir}/stats/${f}`);

const missing = new Map(); // id -> {team, pos}  (later files overwrite earlier ones)
const statTeam = {}; // id -> team in the newest stats file that lists the player
for (const f of statsFiles.filter(existsSync))
  for (const r of parseCsv(f)) {
    if (!r.hockeyRef) continue;
    if (!known.has(r.hockeyRef)) missing.set(r.hockeyRef, { team: r.team, pos: r.pos });
    if (/^([A-Z]{3}|\d+TM)$/.test(r.team ?? "")) statTeam[r.hockeyRef] = r.team;
  }

// Existing players whose team differs from the stats, or who were traded (xTM) and are not yet resolved for that marker
const infoById = new Map(info.map((p) => [p.ID, p]));
const multiPath = `${seasonDir}/player_multiple_teams.csv`;
const resolved = new Map(existsSync(multiPath) ? parseCsv(multiPath).map((r) => [r.PLAYERS?.trim(), r.TEAM?.trim()]) : []);
const toSync = Object.entries(statTeam).filter(([id, t]) => {
  const p = infoById.get(id);
  if (!p) return false;
  if (/^\d+TM$/.test(t)) return !(resolved.get(id) === t && /^[A-Z]{3}$/.test(p.NHL)); // already worked out for this marker
  return p.NHL !== t;
});

if (missing.size === 0 && toSync.length === 0) {
  log("player_info.csv already covers every player in the stats, with matching teams; nothing to do.");
  process.exit(0);
}
if (missing.size) log(`${missing.size} player(s) missing from player_info.csv: ${[...missing.keys()].join(", ")}`);

const roster = await fetchNhlRosters(season);
const added = [];

for (const [id, st] of missing) {
  let name, birthDate, team = st.team;
  const hit = matchHockeyRefId(id, roster);
  if (hit) {
    ({ birthDate } = hit);
    name = `${hit.first} ${hit.last}`;
    if (/^\d+TM$/.test(team)) team = hit.team; // traded mid-season: use the current club
    log(`${id}: resolved via NHL API -> ${name} (${birthDate}, ${team})`);
  } else {
    const page = await fetchHockeyRefPage(id);
    if (!page) {
      log(`${id}: could not be resolved this run; will be retried next run`);
      continue;
    }
    ({ name, birthDate } = page);
    if (/^\d+TM$/.test(team)) team = roster.find((e) => normalize(`${e.first}${e.last}`) === normalize(name))?.team ?? team;
    log(`${id}: resolved via Hockey-Reference -> ${name} (${birthDate}, ${team})`);
  }
  added.push({ ID: id, Name: name, BirthDate: birthDate, Pos: st.pos, NHL: team, HockeyDB: "", PuckPedia: puckPediaSlug(name) });
}

// Team updates for players already in player_info.csv. xTM -> current club from the NHL rosters (by name and birth
// date, falling back to the Hockey-Reference id); no unique match -> unchanged.
const teamUpdates = {};
const newMarkers = {};
for (const [id, t] of toSync) {
  if (!/^\d+TM$/.test(t)) { teamUpdates[id] = t; continue; }
  const p = infoById.get(id);
  let hits = roster.filter((e) => normalize(`${e.first}${e.last}`) === normalize(p.Name ?? ""));
  if (hits.length > 1) hits = hits.filter((e) => e.birthDate === p.BirthDate);
  const hit = hits.length === 1 ? hits[0] : matchHockeyRefId(id, roster);
  if (hit) { teamUpdates[id] = hit.team; newMarkers[id] = t; }
  else log(`${id}: stats say ${t} but no NHL roster match; team left as ${p.NHL}`);
}

// Append new rows, preserving the file's existing layout (header, LF line endings, no trailing newline).
const appended = appendPlayers(readFileSync(infoPath, "utf-8"), added);
const { text, changes } = setNhlTeams(appended, teamUpdates);
for (const c of changes) log(`${c.id}: team ${c.from} -> ${c.to}`);
const multiText = Object.keys(newMarkers).length ? upsertMultipleTeams(existsSync(multiPath) ? readFileSync(multiPath, "utf-8") : "", newMarkers) : null;

if (DRY_RUN) {
  log("DRY_RUN: would append:\n" + added.map((p) => Object.values(p).join(",")).join("\n") + `\n(${changes.length} team change(s))`);
} else {
  writeFileSync(infoPath, text);
  if (multiText !== null) writeFileSync(multiPath, multiText);
  log(`added ${added.length} player(s), changed ${changes.length} team(s); ${siteRequests} site request(s) used`);
}
