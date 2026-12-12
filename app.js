// The Cloudflare Worker that runs searches (worker/worker.js)
const WORKER_URL = "https://cheap-flights.mastermouse14.workers.dev";
const MAX_SEARCHES = 20;   // keep the same as worker.js
const SAVED_KEY = "cheap-flights-results";
const PASSCODE_KEY = "cheap-flights-passcode";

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

// Search: sends the search to the Worker and shows what comes back
let pending = null; // the search running now, shown as a waiting card

try { $("passcode").value = localStorage.getItem(PASSCODE_KEY) || ""; } catch { /* not remembered */ }

$("search").addEventListener("submit", async e => {
  e.preventDefault();
  if (pending) return;
  // Anything typed but not added yet counts too
  for (const name of AIRPORTS) if ($(`${name}-in`).value) add(name);
  if (!lists.from.length || !lists.to.length || !lists.depart.length) { say("Add at least one From airport, one To airport and one departure date."); return; }
  const n = lists.depart.length * Math.max(1, lists.return.length);
  if (n > MAX_SEARCHES) { say(`That is ${n} searches; remove some dates (the most at once is ${MAX_SEARCHES}).`); return; }
  const passcode = $("passcode").value.trim();
  if (!passcode) { say("Enter the passcode."); return; }
  try { localStorage.setItem(PASSCODE_KEY, passcode); } catch { /* not remembered */ }

  const request = { ...JSON.parse(JSON.stringify(lists)), nonstop: $("nonstop").checked };
  pending = { id: Date.now().toString(36), request };
  say("");
  $("go").disabled = true;
  $("go").textContent = "Searching…";
  drawSaved();
  try {
    const res = await fetch(WORKER_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...request, passcode }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `The search service returned ${res.status}.`);
    saveSearch({ ...pending, result: data });
  } catch (err) {
    say(err instanceof TypeError ? "Couldn't reach the search service. Check your connection and try again." : err.message);
  } finally {
    pending = null;
    $("go").disabled = false;
    $("go").textContent = "Search";
    drawSaved();
  }
});

// ---------- Results ----------
// Results of searches made from this browser are remembered here, newest first
function savedSearches() {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY)) || []; } catch { return []; }
}
function saveSearch(s) {
  const all = [s, ...savedSearches().filter(x => x.id !== s.id)].slice(0, 8);
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(all)); } catch { /* not remembered */ }
  if (!savedSearches().some(x => x.id === s.id)) shownOnly = s; // storage unavailable: still show it
}
let shownOnly = null;

$("results").addEventListener("click", e => {
  const remove = e.target.closest("[data-remove]");
  if (!remove) return;
  const all = savedSearches().filter(x => x.id !== remove.dataset.remove);
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(all)); } catch { /* not remembered */ }
  if (shownOnly?.id === remove.dataset.remove) shownOnly = null;
  drawSaved();
});

const money = n => `$${Number(n).toLocaleString()}`;
const time = t => (t ? new Date(t.replace(" ", "T")).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "–");
const hours = m => (m ? `${Math.floor(m / 60)}h ${m % 60}m` : "–");
const dateText = d => new Date(`${d}T12:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

function resultCard(s) {
  const r = s.request;
  const head = `<div class="card-head"><h2>${esc(r.from.join(", "))} → ${esc(r.to.join(", "))}</h2>
    ${s.result ? `<button type="button" class="remove" data-remove="${esc(s.id)}" title="Remove these results">×</button>` : ""}</div>
    <p class="muted small">${r.depart.map(dateText).join(", ")}${r.return.length ? ` · back ${r.return.map(dateText).join(", ")}` : " · one way"}${r.nonstop ? " · nonstop" : ""}</p>`;
  const result = s.result;
  if (!result) return `<article class="card">${head}<p class="muted">✈️ Searching for flights… this can take up to a minute.</p></article>`;
  const rows = result.options.map(o => {
    const first = o.legs[0], last = o.legs[o.legs.length - 1];
    return `<tr>
      <td class="price">${money(o.price)}</td>
      <td>${esc(first.from)} → ${esc(last.to)}</td>
      <td>${dateText(o.depart_date)}${o.return_date ? ` – ${dateText(o.return_date)}` : ""}</td>
      <td>${esc([...new Set(o.legs.map(l => l.airline))].join(", "))}<span class="muted small">${o.legs.map(l => esc(l.number)).join(", ")}</span></td>
      <td>${time(first.depart)}<span class="muted small">arrives ${time(last.arrive)}</span></td>
      <td>${o.stops ? `${o.stops} stop${o.stops > 1 ? "s" : ""}` : "Nonstop"}<span class="muted small">${hours(o.minutes)}</span></td>
      <td>${o.link?.startsWith("https://") ? `<a class="book" href="${esc(o.link)}" target="_blank" rel="noopener">View flight</a>` : ""}</td>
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
  const all = [pending, shownOnly, ...savedSearches()].filter(Boolean);
  $("results").innerHTML = all.map(resultCard).join("");
}

drawLists();
drawSaved();
