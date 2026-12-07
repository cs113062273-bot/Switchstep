"""Extract every MBTA elevator-closure alert from a downloaded LAMP Parquet file
with the stops its informed entities name, for the alert audit
(scripts/alert-audit.mjs). Usage: python scripts/extract-alert-stops.py LAMP_RT_ALERTS.parquet out.json"""
import json
import sys

import polars as pl

rows = (
    pl.scan_parquet(sys.argv[1])
    .filter((pl.col("effect_detail") == "ELEVATOR_CLOSURE") & pl.col("informed_entity.facility_id").is_not_null())
    .group_by("id", pl.col("informed_entity.facility_id").alias("lift"))
    .agg(
        pl.col("informed_entity.stop_id").drop_nulls().unique().sort().alias("stops"),
        pl.col("created_timestamp").min().alias("created"),
        pl.col("last_modified_timestamp").max().alias("modified"),
        pl.col("closed_timestamp").max().alias("closed"),
        pl.col("header_text.translation.text").drop_nulls().first().alias("title"),
    )
    .sort("created", "id", "lift")
    .collect()
)
out = [{**row, "id": str(row["id"])} for row in rows.iter_rows(named=True)]
with open(sys.argv[2], "w", encoding="utf-8") as handle:
    json.dump({"source": "https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet", "alerts": out}, handle, separators=(",", ":"))
print(f"{len(out)} alert/elevator pairs, {len({row['id'] for row in out})} alerts")
