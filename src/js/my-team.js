// The "My team" picker shown in every page's header (see `head` and `header` in observablehq.config.js).
//
// A GM picks their team once; it is remembered in this browser (localStorage, so it survives closing the tab) and the
// pages highlight it (src/components/myTeam.js does the per-page work, styles/my-team.css the look). This is a display
// preference only: nothing is secret, and anything that changes league data still asks for the team's password.
//
// Runs in the page <head> before the page's own code, so window.FHL_MY_TEAM is already set when the pages read it.
// The build supplies the teams in window.FHL_TEAMS = [{abbr, name, owner, names}].
(function () {
  var STORAGE_KEY = 'fhl-my-team';
  var teams = window.FHL_TEAMS || [];
  var isTeam = function (abbr) { return teams.some(function (t) { return t.abbr === abbr; }); };

  function read() {
    try { return window.localStorage.getItem(STORAGE_KEY); } catch (_e) { return null; } // storage can be blocked
  }
  function write(abbr) {
    try {
      if (abbr) window.localStorage.setItem(STORAGE_KEY, abbr);
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch (_e) {}
  }
  function apply(abbr) {
    window.FHL_MY_TEAM = abbr || null;
    if (abbr) document.documentElement.setAttribute('data-my-team', abbr);
    else document.documentElement.removeAttribute('data-my-team');
  }

  var stored = read();
  apply(isTeam(stored) ? stored : null);

  // Called by the pages after a GM logs in with their password: if no team was picked yet, that team becomes "My team"
  // (without reloading; the highlights appear on the next page). An explicit choice is never overridden.
  window.fhlRememberMyTeam = function (abbr) {
    if (window.FHL_MY_TEAM || !isTeam(abbr)) return false;
    write(abbr);
    apply(abbr);
    var select = document.getElementById('fhl-my-team-select');
    if (select) select.value = abbr;
    return true;
  };

  function init() {
    var select = document.getElementById('fhl-my-team-select');
    if (!select) { setTimeout(init, 50); return; }
    var none = document.createElement('option');
    none.value = ''; none.textContent = '(none)';
    select.appendChild(none);
    teams.forEach(function (t) {
      var opt = document.createElement('option');
      opt.value = t.abbr;
      opt.textContent = t.abbr + (t.owner ? ' (' + t.owner + ')' : '');
      select.appendChild(opt);
    });
    select.value = window.FHL_MY_TEAM || '';
    select.addEventListener('change', function () {
      write(select.value);
      window.location.reload(); // every page reads the team once, when it loads
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
