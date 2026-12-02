# Reproducing the station transfer evaluation

```sh
npm ci
npm test
npm run bench
```

The benchmark opens the supplied [single-file Relate store](../store/mbta.rl) read-only. Results are written to [benchmark.json](benchmark.json). To recreate a second store, run `npm run store -- store/rebuilt.rl`, then `npm run bench -- store/rebuilt.rl`. For the engine CLI, the command below exposes the notice-to-pathway relation using the same file.

```sh
relate --database store/mbta.rl --read-only "MATCH (n:LiftNotice)-[:CLOSES]->(f:Lift)<-[:NEEDS]-(p:Leg) RETURN n.id AS notice, f.id AS lift, collect(p.id) AS pathways LIMIT 5"
```

## Inputs

The checked-in topology is derived from the MassDOT / MBTA [Fall 2026 feed, version D](https://cdn.mbta.com/archive/20261120.zip), published November 27 and valid November 20 to December 12. It covers 90 stations and 8,083 directed in-station pathways. `npm run data` rebuilds the fixture from this archive. `npm run data -- path/to/feed.zip output.json` works with a local file. [MBTA GTFS extensions](https://github.com/mbta/gtfs-documentation/blob/master/reference/gtfs.md#pathwaystxt) · [Data terms](https://www.mass.gov/doc/developers-license-agreement-11132009/download)

The checked-in alert extract uses the public [MBTA LAMP archive](https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet). It selects closed elevator advisories that map to an explicit lift ID and end within the static feed window. It deduplicates exploded rows and intersects each published active window with the bounds of the snapshot and the advisory closure. When active-period timestamps are absent, it uses the advisory's creation and closure timestamps as its notice lifetime. These records represent published advisories. `python scripts/extract-alerts.py /path/to/mbta-alerts.parquet` regenerates the extract with Polars and the New York IANA time zone. A fresh copy of the rolling LAMP file can include later notices. [LAMP data dictionary](https://github.com/mbta/lamp/blob/main/Data_Dictionary.md#lamp_rt_alerts)

The routing model uses directed walkways, lifts and fare gates. It excludes stairs, escalators, moving sidewalks and explicitly inaccessible endpoints. Each otherwise unidentified lift is grouped by its landing pair. If the only facility in one direction differs from the only facility for the reverse direction, both lift directions are excluded as ambiguous. This isolated two South Station pathways, `sstat-1851` and `sstat-1852`. Cross-station pathways are outside this model. Timing uses published wheelchair duration, published general duration, or distance converted at 0.9 m/s. Defaults are 55 seconds for a lift, 15 for a walkway and 8 for a fare gate when no duration or usable distance is present. The profile renders floor indices schematically.

## Transfer and incident model

Let the active directed graph contain the pathways available under closures already known at departure. A physical lift can control multiple directed legs. A surprise failure can occur immediately before any attempt to take one lift on the proposed path. A feasible recovery starts at that approach landing and removes every leg using the failed lift, including the reverse direction.

For each lift, a reverse shortest-path tree gives a recovery from every mapped landing to the destination. For a proposed route with a prefix of *t* seconds before a lift, the resulting trip duration is *t* plus its shortest recovery. We minimize the maximum of these durations and the normal trip duration, subject to the selected limit on extra normal travel time.

For a fixed maximum *B*, the planner admits a lift leg only if its current prefix plus its recovery fits within *B*. Each extension also fits within the nominal travel budget. Earlier arrival at a point dominates later arrival because both constraints are monotonic in the prefix. This makes a feasible route computable with a shortest-path search. Binary search gives the smallest integer *B*, then shortest normal time breaks ties. This is exact for the defined single-closure model.

For known closures that disconnect a transfer, repair candidates are ranked by the number of distinct lifts needed, then travel time. Labels are dominated at the same point when another label has already arrived at no greater cost using a subset of lifts to reopen. Station impact compares directed reachability across all endpoint pairs with the selected known closures in effect.

## Controlled comparison

The benchmark enumerates the 5,168 directed pairs of distinct mapped entrances or platforms. The nominal graph connects 4,902, including 4,454 at stations with a mapped lift. For the primary comparison, each transfer is crossed with every lift at its station. This gives a fixed denominator of 24,212 outage combinations for both policies. If a route avoids a lift, it completes in its nominal time for that combination. The cost otherwise reflects recovery from the affected approach, or a stranded case when no path remains.

| Comparison | Result |
|---|---:|
| Fastest route plus optimal on-encounter rerouting | 2,638 stranded combinations |
| Minimax route within 60 extra seconds plus the same rerouting | 2,638 stranded combinations |
| Transfers with a lower modeled worst case | 174 / 4,454 |
| Median extra nominal travel among the 174 | 21 seconds |
| Median worst-case travel time saved among the 174 | 19 seconds |
| Improved worst case with zero extra nominal time | 4 transfers |
| Still connected under a known closure | 21,574 / 24,212 |

The last row quantifies overblocking under a coarse station-wide closure rule. The rule treats a station's accessible connections as unavailable on any elevator notice. The fastest-plus-replan baseline already knows the same topology and uses the optimal detour once the outage is discovered. An independent Bellman–Ford implementation uses the input records to verify all nominal times, all known single-lift outcomes and the recovery certificates shown for both policies. The fixture is a single month's topology from a single agency.

The South Station display is sensitive to pace. At 0.6 m/s the fastest route remains the minimax choice within 60 added seconds and its worst modeled time is 23m 32s. At 0.9 m/s the shortest route takes 6m 47s and the minimax route limits the worst case to 7m 06s. At 1.2 m/s the fastest route already avoids all lifts and takes 5m 24s. The browser exposes those three settings and Cypher computes time from the original distance where available.

The archive replay applies every overlapping recorded closure at the selected notice start. It covers 53 windows across 30 stations. At least one of the baseline connections becomes unavailable in 33 windows, with some access remaining in 52. Under [South Station notice 1047953](../public/data/mbta-alerts.json) for lift #926, 60 directed connections disappear. The benchmark separately reconstructs the overlapping closure set from the input dates and verifies each replay's connectivity with Bellman–Ford.

These comparisons measure modeled station journey outcomes. The South Station showcase is a deliberately selected large improvement. Physical navigation, device dimensions, gate widths, station operating hours, unrecorded simultaneous failures, live waiting and real rider travel time require external field evidence. The archived advisory replay verifies behavior under documented conditions and provides no evidence about when riders discovered an outage.
