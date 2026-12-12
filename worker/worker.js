// Cloudflare Worker that runs a flight search for the site and returns the cheapest options.
// The page POSTs the search as JSON; every departure and destination airport go into one
// SerpAPI search, so the searches used are the departure dates times the return dates.
// Needs two secrets (Worker > Settings > Variables and Secrets):
//   SERPAPI_KEY  your SerpAPI key, never sent back to the page
//   PASSCODE     what you type on the page, so nobody else can spend your credits
const SITE = "https://jjpp97.github.io";
const MAX_SEARCHES = 20;   // keep the same as app.js
const KEEP_PER_SEARCH = 5; // cheapest options kept from each date pair
const KEEP_TOTAL = 40;     // cheapest options kept overall
const AIRPORT = /^[A-Z]{3}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const CORS = {
  "Access-Control-Allow-Origin": SITE,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (req.method !== "POST") return reply({ error: "Send a search with POST." }, 405);
    let asked;
    try { asked = await req.json(); } catch { return reply({ error: "The search wasn't valid JSON." }, 400); }
    if (!env.PASSCODE || asked.passcode !== env.PASSCODE) return reply({ error: "Wrong passcode." }, 403);

    const request = check(asked);
    if (typeof request === "string") return reply({ error: request }, 400);
    const pairs = request.depart
      .flatMap(d => (request.return.length ? request.return : [null]).map(r => [d, r]))
      .filter(([d, r]) => !r || r >= d);
    if (!pairs.length) return reply({ error: "Every return date is before every departure date." }, 400);
    if (pairs.length > MAX_SEARCHES) return reply({ error: `That is ${pairs.length} searches; the most allowed at once is ${MAX_SEARCHES}.` }, 400);

    const found = await Promise.all(pairs.map(([d, r]) => searchPair(request, d, r, env.SERPAPI_KEY)));
    return reply({
      request,
      searched: new Date().toISOString(),
      searches: pairs.length,
      errors: found.filter(f => f.error).map(f => f.error),
      options: found.flatMap(f => f.options || []).sort((a, b) => a.price - b.price).slice(0, KEEP_TOTAL),
    });
  },
};

// Returns a clean request, or a message saying what is wrong with it
function check(asked) {
  const each = list => (Array.isArray(list) ? list : []).map(x => String(x).trim());
  const request = {
    from: [...new Set(each(asked.from).map(a => a.toUpperCase()))].sort(),
    to: [...new Set(each(asked.to).map(a => a.toUpperCase()))].sort(),
    depart: [...new Set(each(asked.depart))].sort(),
    return: [...new Set(each(asked.return))].sort(),
    nonstop: Boolean(asked.nonstop),
  };
  for (const field of ["from", "to"]) {
    if (!request[field].length || !request[field].every(a => AIRPORT.test(a))) return `'${field}' needs one or more three-letter airport codes.`;
  }
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10); // a day of slack for time zones
  for (const day of [...request.depart, ...request.return]) {
    if (!DAY.test(day) || isNaN(Date.parse(day))) return `${day} is not a date.`;
    if (day < yesterday) return `${day} has already passed.`;
  }
  if (!request.depart.length) return "Pick at least one departure date.";
  return request;
}

async function searchPair(request, depart, ret, key) {
  const label = depart + (ret ? ` to ${ret}` : "");
  const params = new URLSearchParams({
    engine: "google_flights", currency: "USD", hl: "en", api_key: key,
    departure_id: request.from.join(","),
    arrival_id: request.to.join(","),
    outbound_date: depart,
    type: ret ? "1" : "2", // 1 round trip, 2 one way
  });
  if (ret) params.set("return_date", ret);
  if (request.nonstop) params.set("stops", "1"); // nonstop only

  let data;
  try {
    const res = await fetch("https://serpapi.com/search.json?" + params);
    data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: `${label}: ${data.error || `SerpAPI returned HTTP ${res.status}`}` }; // not the URL: it holds the key
  } catch {
    return { error: `${label}: could not reach SerpAPI` };
  }
  if (data.error) return { error: `${label}: ${data.error}` };

  const link = data.search_metadata?.google_flights_url;
  const options = [...(data.best_flights || []), ...(data.other_flights || [])]
    .filter(o => typeof o.price === "number" && o.flights?.length && (!request.nonstop || o.flights.length === 1))
    .map(o => ({
      depart_date: depart,
      return_date: ret,
      price: o.price,
      stops: o.flights.length - 1,
      minutes: o.total_duration,
      legs: o.flights.map(f => ({
        airline: f.airline,
        number: f.flight_number,
        from: f.departure_airport?.id,
        to: f.arrival_airport?.id,
        depart: f.departure_airport?.time,
        arrive: f.arrival_airport?.time,
        minutes: f.duration,
      })),
      link,
    }))
    .sort((a, b) => a.price - b.price)
    .slice(0, KEEP_PER_SEARCH);
  return { options };
}
