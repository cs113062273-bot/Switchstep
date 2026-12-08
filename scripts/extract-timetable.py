"""Build the compact, dated rapid-transit overlay from the pinned MBTA GTFS ZIP."""
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path
from zipfile import ZipFile
import csv
import io
import json
import sys

root = Path(__file__).resolve().parents[1]
data_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else root / "public/data"
snapshot = json.loads((data_dir / "mbta.json").read_text(encoding="utf-8"))
stations = {station["id"]: station["name"] for station in snapshot["stations"]}
points = {point["id"]: station["id"] for station in snapshot["stations"]
          for point in station["points"] if point["kind"] == "Platform" and point["accessible"]}


def seconds(value):
    hour, minute, second = map(int, value.split(":"))
    return hour * 3600 + minute * 60 + second


def version_day(value):
    return date(int(value[:4]), int(value[4:6]), int(value[6:8]))


with ZipFile(sys.argv[1]) as archive:
    def rows(table):
        with archive.open(f"{table}.txt") as file:
            yield from csv.DictReader(io.TextIOWrapper(file, encoding="utf-8-sig", newline=""))

    routes = {row["route_id"]: row["route_long_name"] or row["route_short_name"] for row in rows("routes")
              if row["route_type"] in ("0", "1") or row["route_id"] in ("741", "742", "743")}
    trips = {row["trip_id"]: (row["route_id"], row["trip_headsign"], row["service_id"]) for row in rows("trips")
             if row["route_id"] in routes and row["wheelchair_accessible"] == "1"}
    trip_calls = defaultdict(list)
    for row in rows("stop_times"):
        if row["trip_id"] not in trips or row["stop_id"] not in points or not row["arrival_time"] or not row["departure_time"]:
            continue
        flags = (1 if row["pickup_type"] in ("", "0") else 0) | (2 if row["drop_off_type"] in ("", "0") else 0)
        if flags:
            trip_calls[row["trip_id"]].append((int(row["stop_sequence"]), row["stop_id"], flags, seconds(row["arrival_time"]), seconds(row["departure_time"])))

    first, last = (version_day(snapshot["source"][key]) for key in ("from", "through"))
    if len(sys.argv) > 4:
        first, last = (date.fromisoformat(value) for value in sys.argv[3:5])
    all_days = [(first + timedelta(days=day)) for day in range((last - first).days + 1)]
    calendars = defaultdict(set)
    used_services = {row[2] for row in trips.values()}
    for row in rows("calendar"):
        if row["service_id"] not in used_services:
            continue
        start, end = version_day(row["start_date"]), version_day(row["end_date"])
        calendars[row["service_id"]].update(day.isoformat() for day in all_days
            if start <= day <= end and row[day.strftime("%A").lower()] == "1")
    for row in rows("calendar_dates"):
        if row["service_id"] not in used_services:
            continue
        day = version_day(row["date"])
        if first <= day <= last:
            if row["exception_type"] == "1":
                calendars[row["service_id"]].add(day.isoformat())
            elif row["exception_type"] == "2":
                calendars[row["service_id"]].discard(day.isoformat())

patterns = defaultdict(list)
for trip, calls in trip_calls.items():
    route, headsign, service = trips[trip]
    ordered = sorted(calls)
    if not calendars[service] or len({points[call[1]] for call in ordered}) < 2:
        continue
    sequence = tuple((call[1], call[2]) for call in ordered)
    if not any(flags & 1 and any(later_flags & 2 for _, later_flags in sequence[index + 1:])
               for index, (_, flags) in enumerate(sequence[:-1])):
        continue
    patterns[(route, headsign, sequence)].append({
        "service": service, "arr": [call[3] for call in ordered], "dep": [call[4] for call in ordered]
    })

pattern_rows = []
for index, ((route, headsign, sequence), runs) in enumerate(sorted(patterns.items())):
    pattern_rows.append({
        "id": str(index), "route": route, "name": routes[route], "headsign": headsign,
        "calls": [{"point": point, "station": points[point], "flags": flags,
                   "position": index} for index, (point, flags) in enumerate(sequence)],
        "runs": sorted(runs, key=lambda run: (run["dep"], run["service"])),
    })
used = {run["service"] for pattern in pattern_rows for run in pattern["runs"]}
data = {"from": first.isoformat(), "through": last.isoformat(), "patterns": pattern_rows,
        "services": [{"id": service, "dates": sorted(calendars[service])} for service in sorted(used)]}
output = data_dir / "mbta-timetable.json"
output.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(f"{len(pattern_rows)} patterns, {sum(len(row['runs']) for row in pattern_rows)} runs and {len(used)} calendars")
