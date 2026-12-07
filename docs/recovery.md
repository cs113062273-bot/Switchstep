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

The same runs also compare each policy against the entire set of routes reachable before each outage. Each fraction uses the same denominator before and after enabling a recovery action.

| Feed | Fixed doorway | Allow other mapped doorways | Station exits only | Allow scheduled rail |
|---|---:|---:|---:|---:|
| Oct 27 | 2,561 / 2,920 | 2,768 / 2,920 | 280 / 305 | 290 / 305 |
| Nov 6 | 1,376 / 1,628 | 1,518 / 1,628 | 183 / 209 | 189 / 209 |
| Nov 20 | 1,544 / 1,804 | 1,708 / 1,804 | 240 / 270 | 251 / 270 |

The archive contains 106 notice starts with multiple concurrent mapped closures across the network, including four notice starts with multiple lifts at the origin station. For the 73 stranded platform cases with a concurrent closure elsewhere, an independent schedule scan compares the fully closed network with a counterfactual that applies only the origin station closures. The additional closures did not change the earliest modeled outcome in these cases. The counts and the origin closure IDs are in the linked reports.

Download the desired ZIP from the [MBTA archive index](https://cdn.mbta.com/archive/archived_feeds.txt) and the [LAMP alert Parquet file](https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet), then run the same pipeline in a separate directory. The alert extraction uses Python with Polars and IANA timezone data.

```sh
mkdir archive-check
node scripts/import-feed.mjs 20261106.zip archive-check/mbta.json https://cdn.mbta.com/archive/20261106.zip
python scripts/extract-alerts.py LAMP_RT_ALERTS.parquet archive-check
python scripts/extract-timetable.py 20261106.zip archive-check
node scripts/store.mjs archive-check/mbta.rl archive-check
node scripts/recovery-benchmark.mjs archive-check/mbta.rl archive-check archive-check/results.json
```

## Agreement with MBTA's per-elevator guidance

MBTA's GTFS `facilities_properties.txt` gives 196 of the 199 mapped elevators an `alternate-service-text`, the agency's own instruction for when that elevator is out. In the bundled feed, 152 of these texts name another elevator in the same station. Forty-two name no elevator, for example "see station personnel", and two name only elevators at other stations. For each of the 152, `npm run bench:guidance -- 20261120.zip` closes that elevator in the Relate graph and recomputes every directed entrance/platform trip whose fastest route used it, 1,514 trips in all. Results: [alternate-service-check.json](alternate-service-check.json).

| Modeled recovery with the elevator closed | Trips | Uses an elevator the MBTA text names |
|---|---:|---:|
| Route inside the station between the same endpoints | 468 | **460** |
| Another mapped doorway | 812 | 372 |
| No step-free route inside the station | 234 | see below |

The eight in-station differences are at Ashmont, where MBTA sends riders along the outdoor busway to the other lobby and the modeled route needs no elevator, and at Park Street #808, where the model uses #804, #812 and #823 instead of the named #979 or #978. Doorway substitution moves the street end of the trip, so it often avoids the elevator the text names.

For the 234 trips with no route inside the station, the check plans a dated journey from Tuesday, December 1 at 10:00 ET with up to two rides, a 90-minute horizon and only that elevator closed. It uses an ordinary weekday because the November 20–22 service had a Red Line diversion. If the exact doorway is unreachable, it allows another mapped doorway. In 108 trips the platform is served only by Commuter Rail or buses, which the rapid-transit timetable does not contain. Of the other 126:

| Dated plan | Trips |
|---|---:|
| Found within two rides and 90 minutes | 122 (8 through another doorway) |
| Exits or boards through an elevator the MBTA text names | **116** |
| Also rides through a station the text names | 76 |

Where the turnaround differs, the modeled plan turns at another station, for example Park Street rather than Harvard for Central or Kenmore rather than Copley for Arlington. The station match is approximate because the texts also name line terminals as train directions. This compares routes with written guidance. It is not a field test of either.

## Network ranking

`networkImpact` in [`src/recovery.js`](../src/recovery.js) closes each of the 199 mapped elevators on its own and counts the directed entrance/platform connections lost at its station, using the same verified connectivity matrices as **Impact**. **Impact → Network** in the browser and the MCP tool `rank_network_lifts` use it.

| Result | Elevators |
|---|---:|
| Leave at least one platform with no step-free entrance or no step-free exit | **67** |
| Cut at least one connection but leave every platform reachable | 54 |
| Have a step-free alternative for every connection they carry | 78 |

The largest counts are South Station #6476 (336 of 930 connections), North Station #732 (238 of 552) and Alewife #813 (96 of 240). The ranking is topological: it counts endpoint pairs and carries no rider demand.

## What the pathway data constrains

The bundled feed's `pathways.txt` has 9,431 rows. Step-free routing keeps walkways, elevators and fare gates and excludes the 910 stair and 187 escalator rows. Walking time uses `wheelchair_length` (7,562 rows) at the stated pace, and elevators use `wheelchair_traversal_time` (498 rows). `min_width` is empty in every row, so the model cannot screen pathways by clear width. `max_slope` appears on 152 rows, with a maximum of 0.083, which equals the 1:12 ramp limit. Slope therefore excludes no pathway in this feed.
