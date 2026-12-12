// The repository this site lives in. Searches are opened as issues there and run by its Action.
const REPO = "jjpp97/Cheap-Flights-Site";
const MAX_SEARCHES = 20;   // keep the same as search.py
const POLL_MS = 10000;
const POLL_FOR_MS = 6 * 60000;
const SAVED_KEY = "cheap-flights-searches";

const lists = { from: [], to: [], depart: [], return: [] };
const esc = text => String(text ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const $ = id => document.getElementById(id);

// ---------- The form ----------
const AIRPORTS = ["from", "to"];
const DATES = ["depart", "return"];

function add(name) {
  const input = $(`${name}-in`);
  const value = input.value.trim().toUpperCase();
  if (!value) return;
  if (!/^[A-Z]{3}$/.test(value)) { say("Airports are three-letter codes, like SLC."); return; }
  if (!lists[name].includes(value)) lists[name].push(value);
  lists[name].sort();
  input.value = "";
  input.focus();
  drawLists();
}

function toggleDate(name, day) {
  lists[name] = lists[name].includes(day) ? lists[name].filter(v => v !== day) : [...lists[name], day].sort();
  drawLists();
}

function drawLists() {
  for (const [name, values] of Object.entries(lists)) {
    const label = DATES.includes(name) ? dateText : v => v;
    $(`${name}-list`).innerHTML = values.map(v =>
      `<button type="button" class="chip" data-list="${name}" data-value="${esc(v)}" title="Remove">${esc(label(v))} ×</button>`).join("");
  }
  DATES.forEach(drawCalendar);
  const n = lists.depart.length * Math.max(1, lists.return.length);
  $("cost").textContent = n ? `${n} search${n === 1 ? "" : "es"} (one per pair of dates)${n > MAX_SEARCHES ? `: the most at once is ${MAX_SEARCHES}` : ""}` : "";
}

function say(text) { $("form-note").textContent = text; }

// ---------- Calendars ----------
// Each calendar shows one month; days before today can't be picked
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = new Date();
const thisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
const shown = { depart: thisMonth, return: thisMonth };

function drawCalendar(name) {
  const month = shown[name];
  const y = month.getFullYear(), m = month.getMonth();
  const blanks = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();
  const cells = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(d => `<span class="dow">${d}</span>`);
  for (let i = 0; i < blanks; i++) cells.push("<span></span>");
  for (let d = 1; d <= days; d++) {
    const day = iso(new Date(y, m, d));
    const cls = ["day", lists[name].includes(day) && "on", day === iso(today) && "today"].filter(Boolean).join(" ");
    cells.push(`<button type="button" class="${cls}" data-cal="${name}" data-day="${day}"${day < iso(today) ? " disabled" : ""}
      aria-pressed="${lists[name].includes(day)}">${d}</button>`);
  }
  $(`${name}-cal`).innerHTML = `<div class="cal-head">
      <button type="button" data-cal="${name}" data-move="-1" aria-label="Previous month"${month <= thisMonth ? " disabled" : ""}>‹</button>
      <span>${month.toLocaleDateString([], { month: "long", year: "numeric" })}</span>
      <button type="button" data-cal="${name}" data-move="1" aria-label="Next month">›</button>
    </div><div class="cal-grid">${cells.join("")}</div>`;
}

document.querySelectorAll("[data-add]").forEach(b => b.addEventListener("click", () => add(b.dataset.add)));
for (const name of AIRPORTS) {
  $(`${name}-in`).addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(name); }
  });
}
document.addEventListener("click", e => {
  const chip = e.target.closest(".chip");
  const cal = e.target.closest("[data-cal]");
  if (chip) {
    lists[chip.dataset.list] = lists[chip.dataset.list].filter(v => v !== chip.dataset.value);
    drawLists();
  } else if (cal?.dataset.day) {
    toggleDate(cal.dataset.cal, cal.dataset.day);
  } else if (cal?.dataset.move) {
    const m = shown[cal.dataset.cal];
    shown[cal.dataset.cal] = new Date(m.getFullYear(), m.getMonth() + Number(cal.dataset.move), 1);
    drawCalendar(cal.dataset.cal);
  }
});

// Search: opens a pre-filled issue on GitHub; submitting it there starts the search
$("search").addEventListener("submit", e => {
  e.preventDefault();
  // Anything typed but not added yet counts too
  for (const name of AIRPORTS) if ($(`${name}-in`).value) add(name);
  if (!lists.from.length || !lists.to.length || !lists.depart.length) { say("Add at least one From airport, one To airport and one departure date."); return; }
  const n = lists.depart.length * Math.max(1, lists.return.length);
  if (n > MAX_SEARCHES) { say(`That is ${n} searches; remove some dates (the most at once is ${MAX_SEARCHES}).`); return; }
  const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const search = { id, ...lists, nonstop: $("nonstop").checked };
  const title = `Flight search ${id}: ${lists.from.join(",")} to ${lists.to.join(",")}`;
  const body = "Submit this issue to run the search. Results appear on the site in about a minute.\n\n```json\n" + JSON.stringify(search) + "\n```\n";
  window.open(`https://github.com/${REPO}/issues/new?` + new URLSearchParams({ title, body }), "_blank", "noopener");
  saveSearch({ id, request: search, asked: Date.now() });
  say("Submit the issue that just opened on GitHub. The results will show up below.");
  drawSaved();
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, POLL_MS);
});

// ---------- Results ----------
// Searches made from this browser are remembered here, newest first
function savedSearches() {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY)) || []; } catch { return []; }
}
function saveSearch(s) {
  const all = [s, ...savedSearches().filter(x => x.id !== s.id)].slice(0, 10);
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(all)); } catch { /* not remembered */ }
}

const found = {}; // id -> results file, once it exists

async function fetchResult(id) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/contents/results/${id}.json`,
    { headers: { Accept: "application/vnd.github.raw+json" }, cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
  return res.json();
}

const money = n => `$${Number(n).toLocaleString()}`;
const time = t => (t ? new Date(t.replace(" ", "T")).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "–");
const hours = m => (m ? `${Math.floor(m / 60)}h ${m % 60}m` : "–");
const dateText = d => new Date(`${d}T12:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

function resultCard(s) {
  const r = s.request;
  const head = `<h2>${esc(r.from.join(", "))} → ${esc(r.to.join(", "))}</h2>
    <p class="muted small">${r.depart.map(dateText).join(", ")}${r.return.length ? ` · back ${r.return.map(dateText).join(", ")}` : " · one way"}${r.nonstop ? " · nonstop" : ""}</p>`;
  const result = found[s.id];
  if (!result) {
    const waiting = Date.now() - s.asked < POLL_FOR_MS;
    return `<article class="card">${head}<p class="muted">${waiting ? "Waiting for results… (submit the GitHub issue if you haven't)" : "No results yet. Check the issue on GitHub, or the Actions tab, for what went wrong."}</p></article>`;
  }
  const rows = result.options.map(o => {
    const first = o.legs[0], last = o.legs[o.legs.length - 1];
    return `<tr>
      <td class="price">${money(o.price)}</td>
      <td>${esc(first.from)} → ${esc(last.to)}</td>
      <td>${dateText(o.depart_date)}${o.return_date ? ` – ${dateText(o.return_date)}` : ""}</td>
      <td>${esc([...new Set(o.legs.map(l => l.airline))].join(", "))}<span class="muted small">${o.legs.map(l => esc(l.number)).join(", ")}</span></td>
      <td>${time(first.depart)}<span class="muted small">arrives ${time(last.arrive)}</span></td>
      <td>${o.stops ? `${o.stops} stop${o.stops > 1 ? "s" : ""}` : "Nonstop"}<span class="muted small">${hours(o.minutes)}</span></td>
      <td>${o.link?.startsWith("https://") ? `<a href="${esc(o.link)}" target="_blank" rel="noopener">Google Flights</a>` : ""}</td>
    </tr>`;
  }).join("");
  return `<article class="card">${head}
    <p class="muted small">Searched ${new Date(result.searched).toLocaleString()} · ${result.searches} search${result.searches === 1 ? "" : "es"} used</p>
    ${result.errors.length ? `<p class="note">${result.errors.map(esc).join("<br>")}</p>` : ""}
    ${rows ? `<div class="table-wrap"><table>
      <thead><tr><th>Price</th><th>Route</th><th>Dates</th><th>Airline</th><th>Departs</th><th>Stops</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : '<p class="muted">No flights found for these airports and dates.</p>'}
  </article>`;
}

function drawSaved() {
  $("results").innerHTML = savedSearches().map(resultCard).join("");
}

// Looks for results of searches still waiting, until each has them or has waited too long
let pollTimer = null;
async function poll() {
  clearTimeout(pollTimer);
  const waiting = savedSearches().filter(s => !found[s.id]);
  for (const s of waiting) {
    try {
      const result = await fetchResult(s.id);
      if (result) found[s.id] = result;
    } catch (err) {
      console.warn("Results unavailable", err);
    }
  }
  drawSaved();
  if (savedSearches().some(s => !found[s.id] && Date.now() - s.asked < POLL_FOR_MS)) pollTimer = setTimeout(poll, POLL_MS);
}

drawLists();
drawSaved();
poll();
