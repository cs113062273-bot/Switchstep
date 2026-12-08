# Independent verification

`npm run bench:verify` compares the specific routing, topology and impact cases listed below against independent reference implementations; it does not verify every product result. Cross-station Minimax and the newer access-loss analysis are outside this suite. The recorded results are in [verification.json](verification.json). The GitHub Pages workflow runs these checks on ordinary push deployments, but scheduled deployments and manual deploy-only runs skip them; commits marked `[skip ci]` can skip the push workflow entirely.

## What is compared

Production results come from the full product path: station JSON → Relate graph → Cypher projection → [`src/routing.js`](../src/routing.js). The oracle in [`scripts/oracle.mjs`](../scripts/oracle.mjs) reads the same JSON directly, never queries Relate, and shares no code with the router. It uses a binary-heap Dijkstra, exhaustive path enumeration and exhaustive subset search.

| Check | Scope | Disagreements |
|---|---|---:|
| Cypher projection of every directed pathway (endpoints, seconds, lift) | 8,083 pathways at 90 stations | 0 |
| Native `store/mbta.rl` vs browser WASM graph: topology, lift dependencies | 90 stations | 0 |
| Native vs WASM vs raw notices: closures in effect at each archived notice | 53 notices | 0 |
| Native vs WASM hybrid search ranking | 16 labeled queries | 0 |
| Fastest step-free time and reachability, with no closure and with each single lift closed | 29,916 scenarios (26,476 reachable, 3,440 unreachable) | 0 |
| A closed lift appears in a returned route | same scenarios | 0 |
| Returned route is a connected path from the origin to the requested place whose leg times sum to the reported time | same scenarios | 0 |
| Minimax backup route (worst completion when any one route lift fails on arrival, 60 s budget) vs exhaustive enumeration of every simple path within budget | 4,454 pairs, 1,137,451 enumerated paths | 0 |
| Detour time from each failure landing | every lift on every fastest route above | 0 |
| Minimum set of closed lifts to reopen, then fastest restored route, vs exhaustive subsets | 5,722 blocked pairs from 53 archived and 120 seeded random multi-lift closures | 0 |
| Repair certificate: every returned lift was closed and is used by the returned route, the route is valid with only those lifts reopened and avoids every other closed lift, and reopening exactly that set gives the reported time | same 5,722 pairs | 0 |
| Fastest time and route validity for pairs that stay connected with several lifts closed | 15,988 pairs under the same 173 closure sets | 0 |
| Alternate doorways that still serve a blocked entrance/platform pair, with their times | 2,980 blocked pairs | 0 |
| Connections each lift closure cuts at its station (Impact view) | 199 lifts at 65 stations | 0 |
| Entrance → platform and platform → exit connectivity matrices (Impact view), current and with each lift toggled | 1,204 station states, nominal and under the 173 closure sets | 0 |

The restoration cases need one lift in 4,512 pairs, two in 1,144, three in 60 and four in 6.

## Query latency

Milliseconds per query, over every product query issued during the run. WASM figures are Relate's own `elapsed_ms`; native figures include the Node binding call. Intel i5-13400F, Windows, Node 24, Relate 1.5.0.

| Query | Engine | Samples | p50 | p95 | p99 |
|---|---|---:|---:|---:|---:|
| Station pathways and lift states | WASM | 542 | 2.72 | 21.80 | 22.40 |
| Station pathways and lift states | Native | 90 | 2.44 | 13.43 | 44.36 |
| Pathways that depend on each lift | WASM | 150 | 0.47 | 0.91 | 1.19 |
| Archived closures in effect | WASM | 318 | 0.14 | 0.25 | 0.46 |
| Hybrid station and doorway search | WASM | 16 | 4.31 | 9.91 | 9.91 |
| Full recovery analysis (all Cypher plus routing, three example journeys) | WASM | 60 | 12.54 | 82.61 | 84.58 |

The browser lists every Cypher call behind the current result under **Evidence → Relate queries behind this result**. Calls are grouped by statement, and each group expands to the individual calls with their full parameters, row count, Relate time, plan-cache status and the analysis step that issued them.

The time-dependent **Wait and replan** option is checked separately: `npm run bench:temporal` compares the shipped recovery analysis with a reference replay over raw JSON in all 30 archived cases ([details](temporal.md#in-the-product)).

## Limits

The oracle verifies the model's internal consistency on the published GTFS pathways. It does not measure real walking times, the street connection between separate entrances or whether a lift was actually working. Random closures use seed 20261206.

The checks above do not independently verify the across-network minimax algorithm or the live context graph street-aware access-loss classification. The network search considers journeys up to 15 minutes later than the earliest arrival, with at most three trains; recovery may use one additional train. Its avoidable-failure comparison excludes elevators that every candidate journey must use.
