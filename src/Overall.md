---
theme: dashboard
toc: false
---

# Overall Player Statistics

```js
import {playerLinksFormat} from "./components/playerLink.js";
import {markRow} from "./components/myTeam.js";

// Load the data files
const playerInfo = await FileAttachment("./data/allplayers.json").json();
const _params = new URLSearchParams(window.location.search);
const _season = _params.get("season") || playerInfo.currentSeason;
const _sd = playerInfo.data[_season];

const periodSelector = Inputs.select(_sd.availablePeriods, {label: "Select Period:", value: _sd.availablePeriods[_sd.availablePeriods.length-1]});
const selectedPeriod = Generators.input(periodSelector);

const teamSelector = Inputs.select(_sd.teams, {label: "Select Team:"});
const selectedTeam = Generators.input(teamSelector);

```
${periodSelector}
${teamSelector}
${searchInput}

```js
const playersToSearch = _sd.playerData.map(p => p[selectedPeriod]).filter((p) => (selectedTeam === "All") || (p.FHL === selectedTeam));
const searchInput = Inputs.search(playersToSearch);
const searchPlayers = Generators.input(searchInput);
```

<div class="tab-content">
${Inputs.table(searchPlayers, {
    columns: ["Name", "PLAYER_ID", "Position", "FHL", "GamesPlayed", "Goals", "Assists", "PIM", "Hits", "Toughness", "Blocks", "Take", "Give", "TOI", "DStat", "Wins", "Losses", "Ties", "SO", "GA", "SA", "Rating", "NHLTeam", "Salary", "Contract"],
    header: {
    Name: "Player Name",
    PLAYER_ID: "Links",
    Position: "Pos",
    Salary: "Salary",
    Contract: "Contract",
    Goals: "G",
    Assists: "A",
    PIM: "PIM",
    Hits: "Hits",
    Toughness: "TGH",
    Blocks: "Blks",
    Take: "Take",
    Give: "Give",
    TOI: "TOI",
    DStat: "D-GStat",
    Wins: "W",
    Losses: "L",
    Ties: "T",
    SO: "SO",
    GA: "GA",
    SA: "SA",
    GamesPlayed: "GP",
    NHLTeam: "NHL",
    Rating: "Rate"
    },
    format: {
    Name: (x, i, data) => {
        return data[i].Drafted ? x : html`<span style="background-color: yellow;">${x}</span>`;
    },
    PLAYER_ID: playerLinksFormat,
    FHL: markRow,
    Goals: x => x !== null ? x : "",
    Assists: x => x !== null ? x : "",
    Toughness: x => x !== null ? x : "",
    PIM: x => x !== null ? x : "",
    Hits:  x => x !== null ? x : "",
    Blocks:  x => x !== null ? x : "",
    Take:  x => x !== null ? x : "",
    Give:  x => x !== null ? x : "",
    TOI:  x => x !== null ? x : "",
    Wins:  x => x !== null ? x : "",
    Losses:  x => x !== null ? x : "",
    Ties:  x => x !== null ? x : "",
    SO:  x => x !== null ? x : "",
    GA:  x => x !== null ? x : "",
    SA:  x => x !== null ? x : "",
    DStat: x => x !== null ? x.toFixed(2) : "",
    Rating: x => x.toFixed(0)
    },
    width: {
    PLAYER_ID: 90,
    Position: 20,
    Goals: 40,
    Assists: 40,
    PIM: 40,
    Hits: 40,
    Toughness: 40,
    Blocks: 40,
    Take: 40,
    Give: 40,
    TOI: 70,
    DStat: 70,
    Record: 70,
    SO: 40,
    GA: 50,
    SA: 60,
    GamesPlayed: 40,
    NHLTeam: 40,
    Rating: 40,
    Wins: 40,
    Losses: 40,
    Ties: 40,
    Salary: 40,
    Contract: 40,
    },
    rows: 50,
    sort: "Rating",
    reverse: true,
    select: false
})}
</div>

<a href="./data/allplayers.csv" download>Download CSV stats</a>
