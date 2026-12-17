---
theme: dashboard
toc: false
---

# Free Agents & Waivers

Free-agent signings, waiver cuts and waiver claims are listed here as the commissioner records them. They take effect
in the next period's rosters, before trades and before GMs set their lineups: a team's **Next Period** tab on the
[Team Roster](./Roster) page already shows them. Signed players join in reserve on a C-YY contract. A waiver claim moves
the player to the claiming team with his contract and active/reserve status unchanged, like a trade. A waiver cut costs the
team cash, taken off from the period the cut takes effect (half the salary, for the part of the contract still to run).

```js
import {mineClass} from "./components/myTeam.js";
import {describeTransaction} from "./components/transactions.js";

const rosters = await FileAttachment("./data/rosters.json").json();
const transactionsData = await FileAttachment("./data/transactions.json").json();
const _params = new URLSearchParams(window.location.search);
const _season = _params.get("season") || rosters.currentSeason;
const _rsd = rosters.data[_season];
const log = transactionsData.data[_season] ?? [];
```

```js
const logStatus = (t) => t.skipped ? html`<em style="color:#b91c1c;">Not applied: ${t.skipped}</em>`
  : t.appliedAt ? html`<em>Completed (in period ${t.period}'s rosters)</em>`
  : html`<em>Recorded; takes effect in period ${t.period}'s rosters</em>`;
const logCard = (t) => html`<div class="card ${mineClass([t.team, t.from], "fhl-mine-card")}" style="max-width:50em;">
  <div><strong>${t.team}</strong> ${describeTransaction(t)} · ${new Date(t.at).toLocaleDateString()} · ${logStatus(t)}</div>
</div>`;
// Within a period, signings and waivers (cuts and claims) get their own groups, but only if the period has both
const periodBody = (items) => {
  const kinds = [
    ["Free agents", items.filter((t) => t.type === "sign")],
    ["Waivers", items.filter((t) => t.type !== "sign")]
  ].filter(([, list]) => list.length);
  return kinds.length < 2 ? items.map(logCard) : kinds.map(([label, list]) => html`<details open style="margin:0.5rem 0 0.5rem 1rem;">
    <summary style="cursor:pointer;"><strong>${label}</strong> · ${list.length}</summary>
    ${list.map(logCard)}
  </details>`);
};
// One collapsible group per period, newest first; only the newest starts open
const logGroups = [...Map.groupBy(log, (t) => t.period)].sort(([a], [b]) => b - a)
  .map(([period, items], i) => {
    const d = html`<details style="margin:0.5rem 0;">
      <summary style="cursor:pointer;"><strong>Period ${period}</strong> · ${items.length} ${items.length === 1 ? "transaction" : "transactions"}</summary>
      ${periodBody(items)}
    </details>`;
    d.open = i === 0;
    return d;
  });
const setLogOpen = (open) => () => logGroups.forEach((d) => {
  d.open = open;
  if (open) d.querySelectorAll("details").forEach((sub) => { sub.open = true; });
});
const expandAll = html`<button>Expand all</button>`;
const collapseAll = html`<button>Collapse all</button>`;
expandAll.onclick = setLogOpen(true);
collapseAll.onclick = setLogOpen(false);
display(log.length
  ? html`<div>
      ${logGroups.length > 1 ? html`<div style="display:flex; gap:0.5rem;">${expandAll}${collapseAll}</div>` : ""}
      ${logGroups}
    </div>`
  : html`<p><em>No free-agent signings or waiver transactions recorded this season.</em></p>`);
```
