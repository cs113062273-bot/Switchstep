# Independent verification

`npm run bench:verify` checks every number the product shows against a separate reference implementation. It finishes in about three minutes on a desktop CPU and fails if any comparison disagrees. Raw results: [verification.json](verification.json).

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
| Returned route is a connected path whose leg times sum to the reported time | same scenarios | 0 |
| Minimax backup route (worst completion when any one route lift fails on arrival, 60 s budget) vs exhaustive enumeration of every simple path within budget | 4,454 pairs, 1,137,451 enumerated paths | 0 |
| Detour time from each failure landing | every lift on every fastest route above | 0 |
| Minimum set of closed lifts to reopen, then fastest restored route, vs exhaustive subsets | 5,722 blocked pairs from 53 archived and 120 seeded random multi-lift closures | 0 |
| Connections each lift closure cuts at its station (Impact view) | 199 lifts at 65 stations | 0 |

The restoration cases need one lift in 4,512 pairs, two in 1,144, three in 60 and four in 6.

## Query latency

Milliseconds per query, over every product query issued during the run. WASM figures are Relate's own `elapsed_ms`; native figures include the Node binding call. Intel i5-13400F, Windows, Node 24, Relate 1.5.0.

| Query | Engine | Samples | p50 | p95 | p99 |
|---|---|---:|---:|---:|---:|
| Station pathways and lift states | WASM | 542 | 2.76 | 22.23 | 24.25 |
| Station pathways and lift states | Native | 90 | 2.84 | 17.02 | 91.01 |
| Pathways that depend on each lift | WASM | 150 | 0.51 | 1.06 | 1.40 |
| Archived closures in effect | WASM | 318 | 0.15 | 0.31 | 0.56 |
| Hybrid station and doorway search | WASM | 16 | 5.34 | 16.22 | 16.22 |
| Full recovery analysis (all Cypher plus routing, three example journeys) | WASM | 60 | 13.12 | 91.44 | 94.89 |

The browser shows the Cypher, parameters, row counts and Relate time for the current result under **Evidence → Relate queries behind this result**.

## Limits

The oracle verifies the model's internal consistency on the published GTFS pathways. It does not measure real walking times, the street connection between separate entrances or whether a lift was actually working. Random closures use seed 20261206.
