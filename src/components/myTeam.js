// "My team": the team a GM picked in the header (src/js/my-team.js), highlighted on every page.
// Site-only (it reads window.FHL_MY_TEAM / window.FHL_TEAMS, which the head script sets); the pure helpers take the team
// and the team list as arguments so they can be tested without a browser.
//
// Use from a page:
//   Inputs.select(teams, {value: defaultTeam(teams)})      open a team picker on my team
//   format: {team: markRow}                                 highlight the whole table row when that cell is my team
//   format: {r1: markCell}                                  highlight only the cell (e.g. who holds a draft pick)
//   html`<div class=${mineClass([t.from, t.to], "fhl-mine-card")}>`   anything else
// The look is in styles/my-team.css.

const browser = () => globalThis.window ?? {};

// The team picked in this browser (an abbreviation such as "ANA"), or null
export const myTeam = () => browser().FHL_MY_TEAM ?? null;

const allTeams = () => browser().FHL_TEAMS ?? [];

// Does `value` refer to team `mine`? Matches the abbreviation and every name the team has had (case-insensitive), and
// a draft label such as "BOS(ANA)" (BOS's pick, now held by ANA) by its holder.
export function isMine(value, mine = myTeam(), teams = allTeams()) {
  if (!mine || value === null || value === undefined) return false;
  const text = String(value).trim().toUpperCase();
  if (!text) return false;
  const held = text.match(/^\w+\((\w+)\)$/);
  if (held) return held[1] === mine.toUpperCase();
  if (text === mine.toUpperCase()) return true;
  const team = teams.find((t) => t.abbr === mine);
  return !!team && [team.name, ...(team.names ?? [])].some((n) => n && n.toUpperCase() === text);
}

// The value a team picker should start on: my team if it is one of the choices, otherwise `fallback`
export function defaultTeam(choices, fallback = undefined, mine = myTeam()) {
  return mine && choices.includes(mine) ? mine : fallback;
}

// `className` if any of `values` is my team, else "" (for hand-built HTML)
export const mineClass = (values, className = "fhl-mine-row", mine = myTeam(), teams = allTeams()) =>
  [values].flat().some((v) => isMine(v, mine, teams)) ? className : "";

function mark(value, className) {
  if (!isMine(value)) return value;
  const span = globalThis.document.createElement("span");
  span.className = className;
  span.textContent = String(value);
  return span;
}

// Inputs.table formats (`format: {team: markRow}`). They leave other teams' values exactly as they were.
export const markRow = (value) => mark(value, "fhl-mine-row");
export const markCell = (value) => mark(value, "fhl-mine-cell");

// After a GM logs in with their password: make that team "My team" if none was picked yet
export const rememberTeam = (abbr) => browser().fhlRememberMyTeam?.(abbr) ?? false;
