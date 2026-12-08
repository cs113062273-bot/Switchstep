"""Monthly history of MBTA elevator-closure notices, from the LAMP GTFS-Realtime
alert archive (the same file scripts/extract-alert-stops.py reads).

Counts distinct alerts by the month each was first published. This measures
notices published, not outage hours: the archive's closed and active-period end
times are missing or do not match how long lifts were out, so durations are not
derived here.

Usage: python scripts/notice-history.py LAMP_RT_ALERTS.parquet public/data/notice-history.json
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import polars as pl

MBTA_STATIONS = Path(__file__).resolve().parent.parent / "public" / "data" / "mbta.json"

frame = (
    pl.scan_parquet(sys.argv[1])
    .filter((pl.col("effect_detail") == "ELEVATOR_CLOSURE") & pl.col("informed_entity.facility_id").is_not_null())
    .select(
        pl.col("id"),
        pl.col("informed_entity.facility_id").alias("lift"),
        pl.from_epoch(pl.col("created_timestamp"), time_unit="s").dt.strftime("%Y-%m-%d").alias("day"),
    )
    .with_columns(pl.col("day").str.slice(0, 7).alias("month"))
    .collect()
)

# One row per (alert, elevator): the alert's first month, and the elevator it names.
pairs = frame.group_by("id", "lift").agg(pl.col("month").min().alias("month"))
# The busiest single day, so a spike in the monthly chart can be explained.
busiest = (
    frame.group_by("id").agg(pl.col("day").min().alias("day")).group_by("day").agg(pl.len().alias("alerts"))
    .sort(["alerts", "day"], descending=[True, False]).row(0, named=True)
)
# Distinct alerts per month and per year, and the distinct elevators they name.
months = (
    pairs.group_by("month")
    .agg(pl.col("id").n_unique().alias("alerts"), pl.col("lift").n_unique().alias("elevators"))
    .sort("month")
)
years = (
    pairs.with_columns(pl.col("month").str.slice(0, 4).alias("year"))
    .group_by("year")
    .agg(pl.col("id").n_unique().alias("alerts"), pl.col("lift").n_unique().alias("elevators"))
    .sort("year")
)
# Elevators with the most distinct notices, for the chronic-notice list.
per_lift_all = (
    pairs.group_by("lift")
    .agg(pl.col("id").n_unique().alias("alerts"), pl.col("month").min().alias("first"), pl.col("month").max().alias("last"))
    .sort(["alerts", "lift"], descending=[True, False])
)
per_lift = per_lift_all.head(10)
total_alerts = frame["id"].n_unique()
total_elevators = frame["lift"].n_unique()
through = pl.scan_parquet(sys.argv[1]).select(pl.from_epoch(pl.col("created_timestamp").max(), time_unit="s")).collect().item()

# Names from the station data the browser uses (public/data/mbta.json).
with open(MBTA_STATIONS, encoding="utf-8") as handle:
    names = {lift["id"]: lift["detail"] for station in json.load(handle)["stations"] for lift in station["lifts"]}
chronic = [{**row, "name": names.get(row["lift"], "")} for row in per_lift.to_dicts()]

# Months with no notices are kept, so the series has no gaps.
first, last = months["month"][0], months["month"][-1]
print(f"{total_alerts} alerts, {total_elevators} elevators")
calendar = pl.DataFrame({"month": pl.date_range(
    datetime.strptime(first, "%Y-%m").date(), datetime.strptime(last, "%Y-%m").date(), interval="1mo", eager=True
).dt.strftime("%Y-%m")})
series = calendar.join(months, on="month", how="left").fill_null(0)

out = {
    "source": "https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet",
    "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "measure": "distinct elevator-closure alerts by the month first published; not outage hours",
    "alerts": total_alerts,
    "elevators": total_elevators,
    "period": [first, last],
    "through": through.strftime("%Y-%m-%d"),
    "busiestDay": busiest,
    "months": series.to_dicts(),
    "years": years.to_dicts(),
    "chronic": chronic,
    # Every elevator's count of distinct closure alerts, for failure-weighted route choice.
    "liftAlerts": {row["lift"]: row["alerts"] for row in per_lift_all.to_dicts()},
}
with open(sys.argv[2], "w", encoding="utf-8") as handle:
    json.dump(out, handle, ensure_ascii=False, separators=(",", ":"))
print(f"{out['alerts']} alerts at {out['elevators']} elevators, {first} to {last}")
