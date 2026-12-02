# Can riders still reach the street?

Run `npm run bench:recovery` to produce [recovery-benchmark.json](recovery-benchmark.json). This experiment uses the 53 real, recorded station notice windows and the pinned GTFS timetable. The simulated single-elevator analysis in [evaluation.md](evaluation.md) holds endpoints fixed, so a cut that disconnects them is a genuine infeasibility within the station topology. The recovery experiment changes the action available to the rider and measures each change against a separate denominator.

| Task under a recorded closure | Same-station baseline | Recovery result |
|---|---:|---:|
| Reach the same platform from the street, or the street from the same platform, when the specific mapped doorway fails | 260 directed doorway/platform scenarios disconnect | 164 have a different mapped doorway with a step-free path |
| Reach any mapped street exit in the same station when every station-only exit from the current platform fails | 30 platform/window scenarios lose every station-only path | 11 have a scheduled solution within two boardings and 90 minutes, across 11 notice windows |

Doorway substitution moves the street-side endpoint. It carries no estimated street segment between the two doors. Rail recovery keeps the station fixed and can return on the other platform. Remaining unreachable cases include trips for which the agency advises a shuttle, staff assistance or a maneuver outside the modeled pathway and timetable data.

## Schedule and evidence

`python scripts/extract-timetable.py /path/to/20261120.zip` generates 41 rapid-transit patterns, 19,491 published trips and 30 service calendars for the bundled snapshot. The extractor retains explicit wheelchair-accessible trips with usable boarding/alighting calls and applies calendar exceptions. Relate connects each pattern to its ordered platform calls and date-qualified timetables. Graph projection applies concurrent archived elevator notices across the network. The route solver searches earliest arrival over the state `(point, boardings)`; boarding a service offers all downstream permitted alightings on that same train. A subsequent boarding requires a 30-second buffer after its mapped transfer. The replay starts at the archived notice window start and holds its closure conditions fixed. Times are scheduled, with modeled walking durations.

The benchmark independently computes alternate entrance paths from the raw pathway rows. For rail, a separate solver alternates directional walking relaxation with complete timetable scans by boarding count. It reads the input schedules and notice windows independently of the graph projection and verifies every evaluated scheduled arrival.

## Comparison to posted directions

Seven distinct notices were transcribed into starting platform, published turnaround and named exit elevator where provided. Three fastest itineraries match the published direction. Requiring the specified turnaround and elevator gives a dated route for those same three. Three other cases have a different modeled option and one has no route in the supplied topology. For Copley, notice #1047601 cites elevator #976. Pathways `coecl-016` and `coecl-017` connect it to `door-coecl-bpl`, whose `wheelchair_boarding` value is 2 in the matching snapshot. Relate retains both excluded pathway IDs for evidence. A modeled option still requires field verification. [MBTA LAMP archive and field definitions](https://github.com/mbta/lamp/blob/main/Data_Dictionary.md#lamp_rt_alerts)

| Notice | Published turnaround | Modeled turnaround | Estimated trip |
|---|---|---|---:|
| Revere Beach #1047077 | Wonderland, then elevator #884 | Wonderland, then #884 | 13m 21s |
| Beachmont #1048055 | Suffolk Downs, then #887 | Suffolk Downs, then #887 | 19m 03s |
| Science Park #1047385 | North Station | North Station | 17m 09s |
| Central #1047212 | Kendall/MIT, then #860 as one option | Park Street | 17m 31s |
| Prudential #1047428 | Copley, then #920 | Arlington | 29m 29s |
| World Trade Center #1047677 | Silver Line Way, then #935 | Airport | 34m 23s |
| Copley #1047601 | Kenmore or Prudential, then #976 | Unresolved in mapped data |  |

An archive cross-check found zero overlapping `SHUTTLE`, `STATION_CLOSURE` or `NO_SERVICE` notices at the boarding and alighting stations on the six scheduled legs from the three advisory-matched cases. Historical alert revisions are bounded by the notice's closure time. Actual vehicle running and delays remain unverified. Run `python scripts/check-agency-service.py LAMP_RT_ALERTS.parquet` to reproduce [the service-notice cross-check](recovery-service-check.json).

## Other archive windows

The additional windows end before the bundled November 20 snapshot starts. Each uses its own MBTA GTFS archive and the LAMP notices closed inside its date window. The route code, two-boarding bound, 90-minute search horizon and independent verification stayed fixed.

| Snapshot and notice window | Closure windows | Doorway substitutions | Scheduled exits after every station-only exit is lost |
|---|---:|---:|---:|
| [Oct 27 to Nov 1](recovery-holdout-20261027.json) | 35 | 207 / 359 | 10 / 25 |
| [Nov 6 to Nov 11](recovery-holdout-20261106.json) | 34 | 142 / 252 | 6 / 26 |
| [Bundled Nov 20 onward](recovery-benchmark.json) | 53 | 164 / 260 | 11 / 30 |

These results support date and feed-version stability within MBTA. Counts use a directed doorway/platform pair or a platform/notice-window case. They do not aggregate individual riders.

Download the desired ZIP from the [MBTA archive index](https://cdn.mbta.com/archive/archived_feeds.txt) and the [LAMP alert Parquet file](https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet), then run the same pipeline in a separate directory. The alert extraction uses Python with Polars and IANA timezone data.

```sh
mkdir archive-check
node scripts/import-feed.mjs 20261106.zip archive-check/mbta.json https://cdn.mbta.com/archive/20261106.zip
python scripts/extract-alerts.py LAMP_RT_ALERTS.parquet archive-check
python scripts/extract-timetable.py 20261106.zip archive-check
node scripts/store.mjs archive-check/mbta.rl archive-check
node scripts/recovery-benchmark.mjs archive-check/mbta.rl archive-check archive-check/results.json
```
