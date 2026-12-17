---
theme: dashboard
toc: false
---

# Commissioner

Tools for the league commissioner. GMs don't need anything on this page.

```js
import {callWorker, callTrades, callAccount, pickLabel, pendingSizeProblems, nextPeriodOf, agreedTrades} from "./components/trades.js";
import {waiverCost} from "./components/leagueRules.js";
import {pendingTransactions, applyPendingTransactions, describeTransaction, parseTransactionLines} from "./components/transactions.js";

const rosters = await FileAttachment("./data/rosters.json").json();
const transactionsData = await FileAttachment("./data/transactions.json").json();
const _params = new URLSearchParams(window.location.search);
const _season = _params.get("season") || rosters.currentSeason;
const _rsd = rosters.data[_season];
const isCurrentSeason = _season === rosters.currentSeason;
const nextPeriod = _rsd.latestRosterPeriod + 1; // the period after the newest roster file
const log = transactionsData.data[_season] ?? [];
const contract = `C-${_season.slice(5)}`; // in-season signings are always C-YY (C-27 in 2026-27)

// Who is on which team once the transactions already recorded for the next period have happened
const _tx = applyPendingTransactions({
  abbrs: _rsd.teams,
  rosterOf: (abbr) => _rsd.teamData.find((t) => t.ABBR === abbr).OVERALL.ROSTER,
  transactions: isCurrentSeason ? pendingTransactions(transactionsData, _season, nextPeriod) : []
});
const ownerById = new Map([..._tx.roster].flatMap(([abbr, rows]) => rows.map((p) => [p.PLAYER_ID, abbr])));
const byName = (a, b) => a.name.localeCompare(b.name);
```

## Record transactions

Build a list (by the form or by pasting lines), check it, then submit the whole list at once.

```js
// The list being built. Everything else only calls addItems / removeItem / clearQueue, so editing the list redraws just
// the preview, not the forms.
const queue = Mutable([]);
const playerById = new Map(transactionsData.players.map((p) => [p.id, p]));
const priced = (t) => { // a cut carries what it will cost the team in cash
  if (t.type !== "waive") return t;
  const p = playerById.get(t.player);
  return {...t, cost: waiverCost({salary: p?.salary, contract: p?.contract, period: nextPeriod, season: _season})};
};
const addItems = (...items) => { queue.value = [...queue.value, ...items.map(priced)]; };
const removeItem = (i) => { queue.value = queue.value.filter((_, j) => j !== i); };
const clearQueue = () => { queue.value = []; };
```

```js
// Add one transaction with the form
const typeInput = Inputs.radio(["Sign free agent", "Waive player", "Waiver claim"], {label: "Transaction", value: "Sign free agent"});
const teamInput = Inputs.select(_rsd.teams, {label: "Team"});
const fromInput = Inputs.select(_rsd.teams, {label: "Claimed from"});
const salaryInput = Inputs.number({label: "Salary ($)", min: 0, step: 1, value: 1});
const playerSlot = html`<div></div>`;
const extras = html`<div></div>`;
const formStatus = html`<div style="margin:0.5rem 0;"></div>`;
let playerInput;
const refresh = () => {
  const kind = typeInput.value;
  const sign = kind === "Sign free agent", claim = kind === "Waiver claim";
  const where = claim ? fromInput.value : teamInput.value;
  const choices = (sign
    ? transactionsData.players.filter((p) => !ownerById.has(p.id))
    : (_tx.roster.get(where) ?? []).map((p) => ({id: p.PLAYER_ID, name: p.Name, pos: p.Position, nhl: p.NHLTeam}))).sort(byName);
  playerInput = Inputs.select(choices, {label: sign ? "Free agent" : claim ? "Player claimed" : "Player to waive", format: (p) => `${p.name} (${p.pos}, ${p.nhl})`});
  playerSlot.replaceChildren(playerInput);
  extras.replaceChildren(...(claim ? [fromInput] : []), ...(sign ? [salaryInput, html`<div>Contract: <strong>${contract}</strong></div>`] : []));
};
for (const input of [typeInput, teamInput, fromInput]) input.addEventListener("input", refresh);
refresh();
const addButton = html`<button>Add to list</button>`;
addButton.onclick = () => {
  const p = playerInput.value; // read here: a value generated in this cell would be the generator itself
  const kind = typeInput.value;
  const team = teamInput.value;
  if (!p?.id) { formStatus.textContent = "Pick a player."; return; }
  if (kind === "Waiver claim" && fromInput.value === team) { formStatus.textContent = "A team cannot claim its own player."; return; }
  if (kind === "Sign free agent") {
    const salary = Number(salaryInput.value);
    if (!Number.isInteger(salary) || salary < 0) { formStatus.textContent = "Enter the salary as a whole number."; return; }
    addItems({type: "sign", team, player: p.id, name: p.name, pos: p.pos, salary});
  } else if (kind === "Waiver claim") addItems({type: "claim", team, from: fromInput.value, player: p.id, name: p.name, pos: p.pos});
  else addItems({type: "waive", team, player: p.id, name: p.name, pos: p.pos});
  formStatus.textContent = `Added ${p.name}.`;
};
display(html`<div>${typeInput}${teamInput}${extras}${playerSlot}<div style="margin-top:0.5rem;">${addButton}</div>${formStatus}</div>`);
```

```js
// ...or paste many lines at once
const pasteBox = html`<textarea rows="8" style="width:100%; max-width:50em; font-family:monospace;" placeholder="Paste the FHL Trader waiver report (CLAIMED PLAYERS / WAIVED PLAYERS), or lines like:&#10;waive ANA Player Name&#10;claim BOS from ANA Player Name&#10;sign CAR Player Name 3"></textarea>`;
const pasteStatus = html`<div style="margin:0.5rem 0;"></div>`;
const pasteButton = html`<button>Add pasted lines to list</button>`;
pasteButton.onclick = () => {
  const {items, errors} = parseTransactionLines(pasteBox.value, {players: transactionsData.players, ownerOf: (id) => ownerById.get(id)});
  if (items.length) addItems(...items);
  pasteBox.value = errors.map((e) => e.line).join("\n"); // keep only the lines that need fixing
  pasteStatus.replaceChildren(html`<div>Added ${items.length} line(s).${errors.length ? " These need fixing (left in the box):" : ""}</div>`,
    ...errors.map((e) => html`<div style="color:#b91c1c;">${e.line} — ${e.message}</div>`));
};
display(html`<details style="margin:1rem 0;"><summary><strong>Paste a batch</strong></summary>
  <p style="font-size:0.9em;">Paste the CLAIMED PLAYERS and WAIVED PLAYERS sections of the FHL Trader report as they are, or type one per line:
  <code>waive TEAM Player Name</code>, <code>claim TEAM from OTHER Player Name</code>, <code>sign TEAM Player Name SALARY</code>.
  Names are matched against free agents (signings) or the team's roster (cuts and claims).</p>
  ${pasteBox}<div style="margin-top:0.5rem;">${pasteButton}</div>${pasteStatus}</details>`);
```

```js
// The list so far, and the single submit
const adminPassword = html`<input type="password" placeholder="Commissioner password" autocomplete="off">`;
adminPassword.value = window._fhlAdminPw ?? "";
adminPassword.oninput = () => { window._fhlAdminPw = adminPassword.value; };
const submitStatus = html`<div style="margin:0.5rem 0;"></div>`;
const submitButton = html`<button ${isCurrentSeason && queue.length ? "" : "disabled"}>Submit ${queue.length} transaction(s) for period ${nextPeriod}</button>`;
submitButton.onclick = async () => {
  submitStatus.textContent = "Submitting…";
  const r = await callWorker("transactions/add", {
    password: adminPassword.value, season: _season,
    transactions: queue.map(({type, team, player, salary, from}) => ({type, team, player, salary, from}))
  });
  if (r.ok) { clearQueue(); submitStatus.textContent = `Recorded ${r.data.count}! The dashboard will update in a few minutes.`; }
  else submitStatus.textContent = `FAILED: ${r.error}`; // nothing was recorded; fix the list and submit again
};
const clearButton = html`<button>Clear list</button>`;
clearButton.onclick = clearQueue;
const costs = [...queue.reduce((m, t) => t.cost ? m.set(t.team, (m.get(t.team) ?? 0) + t.cost) : m, new Map())];
display(queue.length ? html`<div>
  <h3>List to submit (${queue.length})</h3>
  ${queue.map((t, i) => {
    const x = html`<button>Remove</button>`;
    x.onclick = () => removeItem(i);
    return html`<div>${i + 1}. <strong>${t.team}</strong> ${describeTransaction({...t, contract})} ${x}</div>`;
  })}
  ${costs.length ? html`<div style="margin-top:0.5rem;">Waiver cost, off cash from period ${nextPeriod}: ${costs.map(([team, c]) => `${team} $${c.toFixed(2)}`).join(" · ")}</div>` : ""}
  <div style="margin-top:0.5rem; display:flex; gap:0.75rem; flex-wrap:wrap; align-items:center;">${adminPassword} ${submitButton} ${clearButton}</div>
  ${submitStatus}
</div>` : html`<p><em>The list is empty.</em> ${submitStatus}</p>`);
```

```js
// Remove recorded transactions (e.g. entered by mistake) before the next period is created
const removable = log.filter((t) => isCurrentSeason && t.period === nextPeriod && !t.appliedAt);
const removeStatus = html`<div style="margin:0.5rem 0;"></div>`;
const removeButton = (t) => {
  const b = html`<button>Remove</button>`;
  b.onclick = async () => {
    removeStatus.textContent = "Submitting…";
    const r = await callWorker("transactions/remove", {password: window._fhlAdminPw ?? "", season: _season, ids: [t.id]});
    removeStatus.textContent = r.ok ? "Removal requested. The dashboard will update in a few minutes." : `FAILED: ${r.error}`;
  };
  return html`<div>${t.team} ${describeTransaction(t)} ${b}</div>`;
};
display(removable.length ? html`<details style="margin-top:1rem;"><summary><strong>Remove a recorded transaction</strong></summary>${removable.map(removeButton)}${removeStatus}</details>` : "");
```

```js
// Commissioner: add a player the daily stats download has not picked up yet, so he can be signed above
const adminPlayerPw = html`<input type="password" placeholder="Commissioner password" autocomplete="off">`;
adminPlayerPw.value = window._fhlAdminPw ?? "";
adminPlayerPw.oninput = () => { window._fhlAdminPw = adminPlayerPw.value; };
const npName = html`<input type="text" size="28" placeholder="Full name" autocomplete="off">`;
const npBirth = html`<input type="date">`;
const npStatus = html`<div style="margin:0.5rem 0;"></div>`;
const npButton = html`<button ${isCurrentSeason ? "" : "disabled"}>Look up and add player</button>`;
npButton.onclick = async () => {
  npStatus.textContent = "Looking him up…";
  const r = await callWorker("players/add", {password: adminPlayerPw.value, season: _season, name: npName.value, birthDate: npBirth.value});
  if (r.ok) {
    const {name, birthDate, pos, nhl} = r.data;
    npName.value = npBirth.value = "";
    npStatus.textContent = `Found ${name} (${pos}, ${nhl === "---" ? "no NHL team" : nhl}, born ${birthDate}). The Hockey-Reference id is being looked up, which takes a minute or two; then the site rebuilds and he can be signed above.`;
  } else npStatus.textContent = `FAILED: ${r.error}`;
};
display(html`<details style="margin-top:1rem;"><summary><strong>Add a player to the player list</strong></summary>
  <p style="font-size:0.9em;">Type the name of a player who is not in the player list yet. His birth date, position and NHL team come from the NHL, his
  Hockey-Reference id from that site. Give the birth date only if two players share the name. He is a free agent until signed above.</p>
  <div style="display:flex; flex-direction:column; gap:0.5rem; max-width:32em;">
    ${npName}<label>Birth date (only if needed) ${npBirth}</label>${adminPlayerPw}<div>${npButton}</div>
  </div>${npStatus}</details>`);
```

## All trade proposals

```js
const tradesData = await FileAttachment("./data/trades.json").json();
const sizeProblems = isCurrentSeason ? pendingSizeProblems({
  trades: agreedTrades(tradesData, _season, nextPeriodOf(_rsd)),
  sizeOf: (abbr) => _tx.roster.get(abbr).length,
  period: nextPeriodOf(_rsd)
}) : new Map();
const sizeNote = (t) => sizeProblems.has(t.id) ? html`<div style="color:#b45309;">⚠ Pending roster size: ${sizeProblems.get(t.id)}</div>` : "";
const rosterPlayerById = new Map(_rsd.teamData.flatMap((t) => t.OVERALL.ROSTER.map((p) => [p.PLAYER_ID, p])));
const tradePlayerText = (id) => {
  const p = rosterPlayerById.get(id);
  return p ? `${p.Name} (${p.Position}, $${p.Salary})` : id;
};

// Commissioner: every proposal of the season, read-only, behind its own password (ADMIN_PASSWORD on the Worker).
const tradesAdminPassword = html`<input type="password" placeholder="Commissioner password" autocomplete="off">`;
const tradesAdminButton = html`<button>Show all trades</button>`;
const tradesAdminStatus = html`<div style="margin:0.5rem 0;"></div>`;
const tradesAdminList = html`<div></div>`;
const statusLabel = {PROPOSED: "Pending", ACCEPTED: "Accepted", APPLIED: "Completed", DECLINED: "Declined", WITHDRAWN: "Withdrawn", COUNTERED: "Countered", VOID: "Void", EXPIRED: "Expired"};
const tradesAdminSide = (side) => [...side.players.map(tradePlayerText), ...side.picks.map(pickLabel)].join("; ") || "nothing";
tradesAdminButton.onclick = async () => {
  tradesAdminStatus.textContent = "Loading…";
  const r = await callTrades("admin-list", {season: _season, password: tradesAdminPassword.value});
  if (!r.ok) { tradesAdminStatus.textContent = `FAILED: ${r.error}`; tradesAdminList.replaceChildren(); return; }
  const {trades} = r.data;
  const counts = Object.entries(Object.groupBy(trades, (t) => t.status)).map(([k, v]) => `${v.length} ${statusLabel[k] ?? k}`).join(" · ");
  tradesAdminStatus.textContent = `${trades.length} proposals${counts ? ` (${counts})` : ""} · updated ${new Date().toLocaleTimeString()}`;
  tradesAdminList.replaceChildren(...trades.map((t) => html`<div class="card" style="max-width:50em;">
    <div><strong>${t.from} → ${t.to}</strong> · <em>${statusLabel[t.status] ?? t.status}</em> · period ${t.period} · proposed ${new Date(t.createdAt).toLocaleString()}${t.respondedAt ? ` · answered ${new Date(t.respondedAt).toLocaleString()}` : ""}${t.counters ? " · counter-offer" : ""}</div>
    <div>${t.from} sends: ${tradesAdminSide(t.give)}</div>
    <div>${t.to} sends: ${tradesAdminSide(t.get)}</div>
    ${t.considerations ? html`<div><strong>Future considerations:</strong> ${t.considerations}</div>` : ""}
    ${t.note ? html`<div><em>"${t.note}"</em></div>` : ""}
    ${t.status === "ACCEPTED" ? sizeNote(t) : ""}
  </div>`));
};
display(html`<div>
  <div style="display:flex; gap:0.75rem; flex-wrap:wrap; align-items:flex-end; margin-top:0.5rem;">${tradesAdminPassword} ${tradesAdminButton}</div>
  ${tradesAdminStatus}${tradesAdminList}
</div>`);
```

## GM passwords and emails

Reset a forgotten password or fix a notification email.

```js
// Commissioner: reset a forgotten password or fix an email, behind the ADMIN_PASSWORD secret on the Worker.
const accountAdminPassword = html`<input type="password" placeholder="Commissioner password" autocomplete="off">`;
const accountAdminTeam = Inputs.select(_rsd.teams, {label: "Team:"});
const accountAdminNewPw = html`<input type="text" placeholder="New password (blank = leave)" autocomplete="off">`;
const accountAdminEmail = html`<input type="text" size="40" placeholder="Email (blank = leave; a single space clears it)" autocomplete="off">`;
const accountAdminLoad = html`<button>Show accounts</button>`;
const accountAdminSave = html`<button>Save for this team</button>`;
const accountAdminStatus = html`<div style="margin:0.5rem 0;"></div>`;
const accountAdminList = html`<div></div>`;

accountAdminLoad.onclick = async () => {
  accountAdminStatus.textContent = "Loading…";
  const r = await callAccount("admin-list", {password: accountAdminPassword.value});
  if (!r.ok) { accountAdminStatus.textContent = `FAILED: ${r.error}`; accountAdminList.replaceChildren(); return; }
  const have = new Set(r.data.accounts.map((a) => a.team));
  const missing = _rsd.teams.filter((t) => !have.has(t));
  accountAdminStatus.textContent = `${r.data.accounts.length} accounts${missing.length ? ` · no account yet: ${missing.join(", ")}` : ""}`;
  accountAdminList.replaceChildren(Inputs.table(r.data.accounts, {
    columns: ["team", "email", "updatedAt"],
    header: {team: "Team", email: "Email", updatedAt: "Last changed"},
    format: {updatedAt: (d) => d ? new Date(d).toLocaleString() : ""},
    select: false
  }));
};

accountAdminSave.onclick = async () => {
  const body = {password: accountAdminPassword.value, team: accountAdminTeam.value};
  if (accountAdminNewPw.value) body.newPassword = accountAdminNewPw.value;
  if (accountAdminEmail.value) body.email = accountAdminEmail.value.trim();
  if (body.newPassword === undefined && body.email === undefined) { accountAdminStatus.textContent = "Nothing to change."; return; }
  accountAdminStatus.textContent = "Saving…";
  const r = await callAccount("admin-set", body);
  accountAdminStatus.textContent = r.ok ? `Saved ${body.team}.` : `FAILED: ${r.error}`;
  if (r.ok) { accountAdminNewPw.value = ""; accountAdminEmail.value = ""; }
};

display(html`<div>
  <div style="display:flex; flex-direction:column; gap:0.5rem; max-width:32em; margin-top:0.5rem;">
    ${accountAdminPassword}
    <div>${accountAdminLoad}</div>
    ${accountAdminTeam}
    ${accountAdminNewPw}
    ${accountAdminEmail}
    <div>${accountAdminSave}</div>
  </div>
  ${accountAdminStatus}${accountAdminList}
</div>`);
```
