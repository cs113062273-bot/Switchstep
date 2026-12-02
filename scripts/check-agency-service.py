"""Cross-check advisory-matched rail legs with archived MBTA service notices."""
from datetime import datetime, time
import json
from pathlib import Path
import sys
from zoneinfo import ZoneInfo

import polars as pl

root = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads((root / path).read_text(encoding="utf-8"))


results = read("docs/recovery-benchmark.json")
notices = {item["entry"]: item for item in read("public/data/mbta-alerts.json")["notices"]}
routes = {pattern["name"]: pattern["route"] for pattern in read("public/data/mbta-timetable.json")["patterns"]}
station_nodes = {
    station["name"]: {station["id"], *(point["id"] for point in station["points"])}
    for station in read("public/data/mbta.json")["stations"]
}
alerts = pl.scan_parquet(sys.argv[1])
closures = alerts.group_by("id").agg(pl.col("closed_timestamp").max().alias("closed"))
service = (
    alerts.filter(pl.col("effect_detail").is_in(["SHUTTLE", "STATION_CLOSURE"]) | (pl.col("effect") == "NO_SERVICE"))
    .select(
        "id", "effect_detail", "informed_entity.route_id", "informed_entity.stop_id",
        "active_period.start_timestamp", "active_period.end_timestamp", "created_timestamp", "last_modified_timestamp",
    )
    .unique().join(closures, on="id").collect()
)
timezone = ZoneInfo("America/New_York")
checked = []
for case in results["agencyChecks"]:
    if not case["matched"]:
        continue
    archived = notices[case["window"]]
    day = datetime.fromtimestamp(archived["start"], timezone).date()
    midnight = int(datetime.combine(day, time(), timezone).timestamp())
    overlaps = set()
    for leg in case["legs"]:
        route = routes[leg["route"]]
        affected = station_nodes[leg["from"]] | station_nodes[leg["to"]]
        start_ride, end_ride = midnight + leg["start"], midnight + leg["end"]
        same_route = pl.col("informed_entity.route_id") == route
        for row in service.filter(same_route | pl.col("informed_entity.route_id").is_null()).iter_rows(named=True):
            stop = row["informed_entity.stop_id"]
            if (stop and stop not in affected) or (not stop and row["informed_entity.route_id"] != route):
                continue
            start = max(row["active_period.start_timestamp"] or 0, row["created_timestamp"] or 0, row["last_modified_timestamp"] or 0)
            end = min(row["active_period.end_timestamp"] or float("inf"), row["closed"] or float("inf"))
            if start < end_ride and end > start_ride:
                overlaps.add((route, str(row["id"]), row["effect_detail"]))
    checked.append({
        "station": case["station"], "elevatorNotice": case["id"], "railLegs": len(case["legs"]),
        "overlappingServiceNotices": [
            {"route": route, "notice": notice, "effect": effect}
            for route, notice, effect in sorted(overlaps)
        ],
    })
output = root / "docs/recovery-service-check.json"
output.write_text(json.dumps({"checked": checked}, indent=2) + "\n", encoding="utf-8")
print(json.dumps(checked, indent=2))
