"""Extract closed MBTA lift advisories from a downloaded LAMP Parquet file."""
from datetime import datetime, time, timezone, timedelta
import json
from pathlib import Path
import sys
from zoneinfo import ZoneInfo

import polars as pl

root = Path(__file__).resolve().parents[1]
data_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else root / "public/data"
fixture = json.loads((data_dir / "mbta.json").read_text(encoding="utf-8"))
archive = Path(sys.argv[1])
zone = ZoneInfo("America/New_York")
first = datetime.combine(datetime.strptime(fixture["source"]["from"], "%Y%m%d"), time(), zone)
last = datetime.combine(datetime.strptime(fixture["source"]["through"], "%Y%m%d") + timedelta(days=1), time(), zone)
stations_by_lift = {lift["id"]: station["id"] for station in fixture["stations"] for lift in station["lifts"] if not lift["inferred"]}

window = (
    pl.scan_parquet(archive)
    .filter(
        (pl.col("effect_detail") == "ELEVATOR_CLOSURE")
        & pl.col("informed_entity.facility_id").is_in(list(stations_by_lift))
        & pl.col("closed_timestamp").is_between(int(first.timestamp()), int(last.timestamp()), closed="left")
    )
    .select(
        "id",
        pl.col("informed_entity.facility_id").alias("lift"),
        pl.col("active_period.start_timestamp").alias("periodStart"),
        pl.col("active_period.end_timestamp").alias("periodEnd"),
        pl.col("created_timestamp").alias("created"),
        pl.col("closed_timestamp").alias("closed"),
        pl.col("header_text.translation.text").alias("title"),
        pl.col("description_text.translation.text").fill_null("").alias("guidance"),
    )
    .unique()
    .collect()
)
notices = []
seen = set()
for row in window.sort(["closed", "id", "lift", "guidance"], descending=[False, False, False, True]).iter_rows(named=True):
    start = max(int(first.timestamp()), row["periodStart"] or row["created"] or 0)
    end = min(row["closed"], row["periodEnd"] or row["closed"] or 0)
    key = (row["id"], row["lift"], start, end)
    if start >= end or key in seen:
        continue
    seen.add(key)
    notices.append({
        "entry": "-".join(map(str, key)),
        "id": str(row["id"]),
        "station": stations_by_lift[row["lift"]],
        "lift": row["lift"],
        "start": start,
        "end": end,
        "basis": "Published active period" if row["periodStart"] else "Notice lifetime",
        "title": row["title"] or "Elevator closure",
        "guidance": " ".join(row["guidance"].split()),
    })
metadata = {
    "name": "MassDOT / MBTA LAMP GTFS Realtime archive",
    "url": "https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet",
    "capturedThrough": datetime.fromtimestamp(max(row["end"] for row in notices), timezone.utc).isoformat() if notices else "",
}
out = data_dir / "mbta-alerts.json"
out.write_text(json.dumps({"source": metadata, "notices": notices}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(f"{len(notices)} windows, {len({n['id'] for n in notices})} published advisories, {len({n['station'] for n in notices})} stations")
