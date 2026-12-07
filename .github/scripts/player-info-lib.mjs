// Editing player_info.csv as text, for update-player-info.mjs. The file's layout is preserved (header, BOM, line
// endings, no trailing newline): only the rows that change are touched.
import { csvParseRows, csvLine } from "../../src/components/csv.js";

const COLUMNS = ["ID", "Name", "BirthDate", "Pos", "NHL", "HockeyDB", "PuckPedia"];

// Appends new players ({ID, Name, BirthDate, Pos, NHL, HockeyDB, PuckPedia}); a field with a comma or a quote in it is
// quoted, so a name like "Smith, Jr." stays one field.
export function appendPlayers(text, players) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return text + players.map((p) => eol + csvLine(COLUMNS.map((c) => p[c] ?? ""))).join("");
}

// Sets the HockeyDB id on the row with this player ID, but only where it is still empty. Every other line is left
// exactly as it was; the player is found by comparing IDs, never by building a pattern from them.
export function setHockeyDbId(text, id, dbId) {
  const parts = text.split(/(\r?\n)/); // lines and their line endings, alternating
  const header = csvParseRows(parts[0].replace(/^﻿/, ""))[0] ?? [];
  const col = header.map((h) => h.trim()).indexOf("HockeyDB");
  if (col < 0) return text;
  return parts
    .map((part, i) => {
      if (i % 2 === 1 || i === 0) return part; // a line ending, or the header
      const fields = csvParseRows(part)[0];
      if (!fields || fields[0].trim() !== id || (fields[col] ?? "") !== "") return part;
      fields[col] = dbId;
      return csvLine(fields);
    })
    .join("");
}

// Sets the NHL team on the rows whose player ID is a key of `teams` ({id: team}), where it differs. Returns the new text
// and the changes made ([{id, from, to}]); every other line is left exactly as it was.
export function setNhlTeams(text, teams) {
  const parts = text.split(/(\r?\n)/);
  const header = csvParseRows(parts[0].replace(/^﻿/, ""))[0] ?? [];
  const col = header.map((h) => h.trim()).indexOf("NHL");
  const changes = [];
  if (col < 0) return { text, changes };
  const out = parts
    .map((part, i) => {
      if (i % 2 === 1 || i === 0) return part;
      const fields = csvParseRows(part)[0];
      const id = fields?.[0].trim();
      if (!id || !Object.hasOwn(teams, id) || !teams[id] || (fields[col] ?? "") === teams[id]) return part;
      changes.push({ id, from: fields[col] ?? "", to: teams[id] });
      fields[col] = teams[id];
      return csvLine(fields);
    })
    .join("");
  return { text: out, changes };
}

// player_multiple_teams.csv (PLAYERS,TEAM) records the "xTM" marker a traded player had when his current club was last
// worked out. Upserts {id: marker}: an existing row gets the new marker, a new player is appended; other lines are
// untouched. A missing/empty file starts from the header.
export function upsertMultipleTeams(text, markers) {
  text = text || "PLAYERS,TEAM";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const remaining = { ...markers };
  const parts = text.split(/(\r?\n)/);
  const out = parts.map((part, i) => {
    if (i % 2 === 1 || i === 0) return part;
    const fields = csvParseRows(part)[0];
    const id = fields?.[0].trim();
    if (!id || !Object.hasOwn(remaining, id)) return part;
    const marker = remaining[id];
    delete remaining[id];
    return fields[1] === marker ? part : csvLine([fields[0], marker]);
  });
  return out.join("") + Object.entries(remaining).map(([id, m]) => eol + csvLine([id, m])).join("");
}
