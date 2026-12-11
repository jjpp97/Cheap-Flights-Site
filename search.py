"""Run one flight search from a GitHub issue and save the cheapest options to results/<id>.json.

The site opens an issue whose body holds the search as JSON (see app.js). The workflow
(.github/workflows/search.yml) passes that body in ISSUE_BODY and the SerpAPI key in SERPAPI_KEY.
Every departure and every destination airport go into one SerpAPI search, so the number of
searches used is the number of departure dates times the number of return dates.

The key is never written to the results or printed.
"""
import datetime
import itertools
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

MAX_SEARCHES = 20      # SerpAPI credits one site search may use
KEEP_PER_SEARCH = 5    # cheapest options kept from each date pair
KEEP_TOTAL = 40        # cheapest options kept overall
RESULTS = pathlib.Path(__file__).resolve().parent / "results"
AIRPORT = re.compile(r"^[A-Z]{3}$")


def read_request():
    body = os.environ.get("ISSUE_BODY", "")
    found = re.search(r"```json\s*(\{.*?\})\s*```", body, re.S)
    if not found:
        sys.exit("No search found in the issue.")
    asked = json.loads(found.group(1))
    request = {
        "id": str(asked.get("id", "")),
        "from": sorted({a.strip().upper() for a in asked.get("from", [])}),
        "to": sorted({a.strip().upper() for a in asked.get("to", [])}),
        "depart": sorted(set(asked.get("depart", []))),
        "return": sorted(set(asked.get("return", []))),
        "nonstop": bool(asked.get("nonstop")),
    }
    if not re.fullmatch(r"[a-z0-9]{6,20}", request["id"]):
        sys.exit("The search has no usable id.")
    for field in ("from", "to"):
        if not request[field] or not all(AIRPORT.match(a) for a in request[field]):
            sys.exit(f"'{field}' needs one or more three-letter airport codes.")
    today = datetime.date.today().isoformat()
    for field in ("depart", "return"):
        for day in request[field]:
            datetime.date.fromisoformat(day)  # raises on a bad date
            if day < today:
                sys.exit(f"{day} has already passed.")
    if not request["depart"]:
        sys.exit("Add at least one departure date.")
    return request


def serpapi(params):
    query = urllib.parse.urlencode({**params, "engine": "google_flights", "currency": "USD", "hl": "en",
                                    "api_key": os.environ["SERPAPI_KEY"]})
    try:
        with urllib.request.urlopen("https://serpapi.com/search.json?" + query, timeout=90) as res:
            return json.load(res)
    except urllib.error.HTTPError as err:
        return {"error": f"SerpAPI returned HTTP {err.code}"}  # not the URL: it holds the key
    except urllib.error.URLError as err:
        return {"error": f"Could not reach SerpAPI: {err.reason}"}


def leg(f):
    return {
        "airline": f.get("airline"),
        "number": f.get("flight_number"),
        "from": f.get("departure_airport", {}).get("id"),
        "to": f.get("arrival_airport", {}).get("id"),
        "depart": f.get("departure_airport", {}).get("time"),
        "arrive": f.get("arrival_airport", {}).get("time"),
        "minutes": f.get("duration"),
    }


def main():
    request = read_request()
    pairs = list(itertools.product(request["depart"], request["return"] or [None]))
    pairs = [(d, r) for d, r in pairs if r is None or r >= d]
    if not pairs:
        sys.exit("Every return date is before every departure date.")
    if len(pairs) > MAX_SEARCHES:
        sys.exit(f"That is {len(pairs)} searches; the most allowed at once is {MAX_SEARCHES}.")

    options, errors = [], []
    for depart, ret in pairs:
        params = {
            "departure_id": ",".join(request["from"]),
            "arrival_id": ",".join(request["to"]),
            "outbound_date": depart,
            "type": 1 if ret else 2,  # 1 round trip, 2 one way
        }
        if ret:
            params["return_date"] = ret
        if request["nonstop"]:
            params["stops"] = 1  # nonstop only
        data = serpapi(params)
        if "error" in data:
            errors.append(f"{depart}{' to ' + ret if ret else ''}: {data['error']}")
            continue
        link = data.get("search_metadata", {}).get("google_flights_url")
        found = []
        for o in data.get("best_flights", []) + data.get("other_flights", []):
            legs = o.get("flights", [])
            if not isinstance(o.get("price"), (int, float)) or not legs:
                continue
            if request["nonstop"] and len(legs) != 1:
                continue
            found.append({
                "depart_date": depart,
                "return_date": ret,
                "price": o["price"],
                "stops": len(legs) - 1,
                "minutes": o.get("total_duration"),
                "legs": [leg(f) for f in legs],
                "link": link,
            })
        options += sorted(found, key=lambda x: x["price"])[:KEEP_PER_SEARCH]

    RESULTS.mkdir(exist_ok=True)
    out = {
        "id": request["id"],
        "request": request,
        "searched": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "searches": len(pairs),
        "errors": errors,
        "options": sorted(options, key=lambda x: x["price"])[:KEEP_TOTAL],
    }
    (RESULTS / f"{request['id']}.json").write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")

    # A short summary for the issue comment
    lines = [f"Searched {len(pairs)} date pair(s); {len(out['options'])} option(s) kept."]
    for o in out["options"][:5]:
        first = o["legs"][0]
        lines.append(f"- ${o['price']} · {first['from']} to {o['legs'][-1]['to']} · {o['depart_date']}"
                     f"{' / ' + o['return_date'] if o['return_date'] else ''} · {first['airline']}"
                     f" · {'nonstop' if not o['stops'] else str(o['stops']) + ' stop(s)'}")
    lines += [f"- Error: {e}" for e in errors]
    pathlib.Path(os.environ.get("SUMMARY_FILE", "summary.md")).write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
