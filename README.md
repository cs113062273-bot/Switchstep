# Switchstep

**When an elevator fails, find the step-free way out, see what the station lost, and know which repair restores it.**

The [live demo](https://cs113062273-bot.github.io/Switchstep/) opens at South Station. The fastest route takes **6m 47s** with elevator #754 open. A backup takes **7m 06s** (19 seconds more). Discovering the outage at the elevator takes the total trip to **16m 44s**, so taking the backup saves **9m 38s** in this modeled scenario.

1. Select **Replay elevator failure** to follow the original route, the outage at #754 and the detour from the landing.
2. Open **Evidence → Cypher that applied the closure** to inspect the two Relate WASM calls with #754 open and closed. The dependency query identifies both directed pathways served by that elevator.
3. Select **Rail turnback recovery** in **Examples**, then open **Recovery** to see how the same graph uses the published timetable to return a rider to the street at Revere Beach in **13m 21s**.

Switchstep turns MBTA station pathways, elevators, recorded closure notices and timetables into a Relate graph. Its routing and impact decisions use relationships read from that graph:

- **Riders today** open **Elevators out now**: Switchstep reads MBTA's live elevator alerts, applies every closure to the graph and shows which platforms have no step-free way in or out, how long each elevator has been out, and whether the trips they saved still work. Where an alert's stop list leaves out a platform the closure strands, it says so: since 2019, 289 MBTA elevator alerts did that, at seven elevators ([alert audit](docs/alert-audit.md)).
- **Riders** replay an elevator failure from the landing where they discover it and compare station reroutes, other doorways, scheduled train turnbacks and, for recorded outages, waiting with the lift status rechecked each minute.
- **Operators** close or reopen any lift from the 3D station or the Impact view and see which entrance–platform connections are lost, which lifts across the network strand a platform on their own and the smallest set of repairs that reconnects a journey.
- **Agents** ask the same graph through a read-only MCP server. The graph decides whether a trip is possible and says so in each answer, and repair what-ifs come from a separate tool, so the agent explains the result instead of guessing it. A local 7B model claimed a route for 19 of 24 blocked trips with the earlier tools and 2 of 24 with these; on the same tools, qwen2.5 7B and 14B answer 86 and 93 of 100 and Qwen3.6-35B-A3B answers all 100 (62 of 64 held out), while on their own the three score 28, 25 and 24 ([benchmark](docs/agent-benchmark.md)). In the app, **Agent runs** replays recorded runs of Qwen3.6-35B-A3B, right and wrong, re-runs every graph decision the model received with Relate WASM in the browser, and opens the trip in the 3D station.
- **Reviewers** open **Evidence** to see the directed pathways behind a result and every Cypher call that produced it, each with its own parameters, rows, Relate time and the analysis step that issued it.

[Live demo](https://cs113062273-bot.github.io/Switchstep/) · [Independent verification](docs/verification.md) · [Recovery benchmark](docs/recovery.md) · [Agent benchmark](docs/agent-benchmark.md) · [Alert audit](docs/alert-audit.md)

## Try it

Open the [live demo](https://cs113062273-bot.github.io/Switchstep/), or run it locally with Node.js 22 or later:

```sh
git clone https://github.com/cs113062273-bot/Switchstep.git
cd Switchstep
npm ci
npm run dev
```

Then open [http://127.0.0.1:5173](http://127.0.0.1:5173). Relate runs in a Web Worker in the browser, so nothing else needs to be installed.

Open **Examples** and pick a case:

| Case | What to try |
|---|---|
| **Surprise elevator failure** · South Station | Select **Replay elevator failure**. The rider discovers #754 out of service at the landing: the detour takes **16m 44s** from departure. In **Risk analysis**, the backup route takes **7m 06s**, 19 seconds more than the fastest route, and within its 2-minute budget has the shortest worst case if any one of its lifts fails on arrival. |
| **Station reroute** · Downtown Crossing | In **Recovery**, compare the routes with #999 closed. Select a step, then **Show 3D**. |
| **Multiple elevator closures** · Government Center | In **Impact**, see which entrance–platform pairs remain after both plaza lifts close and how many each repair restores. |
| **Historical elevator outage** · South Station, Nov 28 | The archived #926 notice cuts 60 directed connections. **Recovery** lists other doorways that still reach the platform. |
| **Rail turnback recovery** · Revere Beach | With every street exit blocked, the scheduled turnback rides to Wonderland and back and exits via #884 in **13m 21s**. Use **Trace journey**. |
| **Conflicting accessibility records** · Copley | **Evidence** compares the notice citing #976 with the GTFS record that marks that entrance inaccessible, and shows which pathways the graph excludes. |
| **Wait for a reopened lift** · Community College, Nov 22 | No scheduled detour exists within two rides. **Wait and replan** checks lift status each minute and exits via #933 once the archive shows it back: **72m 00s**. The planner never reads the reopening time in advance. |

**Walk it live:** in **Station**, select **Walk it live** under the result. A blue pin marks where the rider stands. **Next step**, **To next elevator** and **Walk to the end** move it along the plan, and clicking any dot in the 3D model walks there. Select an elevator in the model to report it **Out of service now**, or choose **Fail when I reach it** to rehearse a surprise: it fails as the rider reaches its landing. Elevators already out in the chosen scenario are out from the first step. Walking only follows open step-free pathways: a place with no such way from the rider is refused, never reached by a jump, and **I am already at…** corrects the position without counting it as walked. After each change the plan is solved again from the rider's position, never from the start: the pathways already walked stay walked (grey), the plan the failure ended stays drawn dashed in red, elevators reported out stay out, and the panel shows the remaining time and the worst case if an elevator ahead fails. You can also choose between the **Resilient** and **Fastest** plans, change the destination, or **Step back**. When no step-free route is left, the panel lists the fallbacks inside the station: leave by another exit, or go back out and re-enter at another entrance (drawn in purple). If the way out also needs an elevator that fails, the rider stops there instead of reaching the street. A scheduled train trip from the rider's position avoids every elevator out on this journey and every known closure at the other stations on the way. With the Surprise elevator failure example, the rider walks the fastest route, tries to board #754 at 4:49, finds it out, and the plan changes from 1m 58s to 11m 55s to go.

**Connected context** (opened from the station view while walking): the journey is written into the Relate graph as `(:Journey)-[:AT|STARTED_AT|HEADS_TO]->(:Point)`, `-[:WALKED|PLANS {order}]->(:Leg)` and every change as an event in order: `(:FailureEvent)-[:CLOSES]->(:Lift)`, `(:RepairEvent)-[:REOPENS]->(:Lift)`, destination and plan changes, each `-[:AT_PLACE]->(:Point)` with the remaining time before and after, joined by `NEXT`, and a failure `-[:RESOLVED_BY]->` its repair. It is read back with Cypher as a chain from the start: the current journey, walked and planned pathways, elevators in service, connected places and available routes. The **Looping illustration** shows a clearly marked simulated failure independently of later actions. Switch to **Current journey** to inspect the actual current journey, its events and connections as they change. Complete loss is red: a platform with no step-free way to or from the street (reaching another platform does not count), an entrance with none to the platforms, or a place with no step-free access at all. A partial loss (some connections gone) is amber. A place that keeps every connection but where at least one takes longer is yellow, with the extra time; all affected places appear in the graph and as rings in the model. The strip opens with the chain in one sentence, and right after a failure the panel says what changed and how the plan from the rider's position changed. Then come the routes calling at those platforms and the recorded notices. At Park Street, #808 out cuts nothing but makes Red Line trips up to 4m 12s slower, for Red and Green-B to Green-E riders. Pathway nodes show whether the rider walked one, plans to use it, or planned to use it before the failure. Selecting a node selects the same lift, pathway or place in 3D; selecting a lift in 3D adds its *what if it failed* chain to the graph.

Actual impact compares all current closures together with the mapped station with those lifts open. A closed lift's individual figures describe what reopening only that lift would restore while other closures remain; some impacts require multiple repairs. A separate what-if describes closing an additional lift. Connected Context exposes the executed multi-hop Cypher linking lifts, pathways, endpoints, services and recorded journey events. The route planner computes access changes from the projected graph; Cypher does not run minimax.

**If an elevator fails on the way** (in **Across the network**): every elevator on a journey between stations is assumed out when the rider reaches it, at the origin, a transfer or the destination. From that landing, at that moment, the timetable planner looks again: walk back, use another elevator, or ride out and back. The card finds the journey with the earliest worst case exactly: a binary search on that worst case, each step a timetable search that only lets the rider rely on an elevator whose failure can still be recovered by the bound, pruned by a lower bound on the remaining time. Detours are searched up to 15 minutes later than the earliest arrival; if none is better within that, it says so instead of claiming an optimum. It names any elevator that every journey found within three hours and three trains needs (a single point of failure within that search: check it before leaving). That one is left out of the worst case, since no journey avoids it. **Rehearse in 3D** opens that station and walks the part of the journey inside it live, with the elevator set to fail on arrival. Example: from Park Street (Boston Common elevator) to Airport, leaving at 9:00 a.m. on 8 December 2026 with every elevator open, the resilient journey avoids #823 and #812, arrives at the same time, and cuts the worst case from 25.9 to 21.9 minutes. #978 at the entrance is a single point of failure. The chosen journey changes with the schedule.

**Reading a replay:** each chapter (approach, outage, detour, backup) is titled inside the 3D view, and the last one shows the result there. When a step-free route from the same entrance avoids the failed elevator, it is drawn in green as the backup a rider could have taken had the outage been known before leaving. Across every entrance-to-platform journey, 304 of 981 single-elevator failures at 27 stations have one (`node scripts/backup-coverage.mjs`). For the other 677 the view says **No step-free backup** and why; Switchstep does not invent a route. Buildings and other scenery between the camera and a route fade as the model turns.

**Try a closure yourself:** in **Station**, select an elevator marker and choose **Close lift**, or select a lift in **Impact** and use **Close**. The route, recovery options, risk frontier, connectivity matrix and query evidence all recompute from the graph. **Impact → Network** ranks all 199 mapped elevators and opens any of them in its station.

**Elevators out now** (top bar) applies the closures in effect right now. **Open with today's closures** opens a station with all of them applied; **Watch** saves the current trip in the browser, and Switchstep rechecks it against the live alerts each time it opens. Without a connection to the MBTA API it uses the snapshot from the last hourly deploy and says so. A GitHub Actions run refreshes that snapshot every hour and redeploys it.

Press **/** to search any of the 65 stations with elevators, their entrances or platforms; misspellings work (`downtwn crossng`). **Outage scenario** applies a simulation, an archived notice or an imported MBTA alert snapshot. **Across the network** (top bar, Boston sample) plans a step-free journey from any station entrance to any other station, on the bundled schedule at the selected Boston departure time (or now), applying current lift closures, and lists what each entrance still reaches within 30 and 60 minutes. Journeys can include a turnback: the planner does not invent a step-free walk between platforms the pathways do not connect.

**Riders' reports** appear in **Elevators out now**. They are public GitHub issues labelled `field-report`, read anonymously and compared with MBTA's closures. Submitting opens a pre-filled issue on GitHub, which needs a GitHub account. Anyone can post, and MBTA does not check the reports, so they are shown as reports, not as facts.

The bundled MBTA timetable retains the November 20 to December 11, 2026 historical feed and uses the published Winter 2027 version D feed from December 12, 2026 through April 3, 2027. It is a dated snapshot, not a live timetable; hourly deployment refreshes elevator alerts, not schedules.

Dates outside the bundled range return SCHEDULE_UNAVAILABLE, not an unreachable result. Selecting another departure date with current closures is a hypothetical scenario, not a historical or future outage forecast. Unconfirmed entrance accessibility and unmapped closed elevators are reported as incomplete data. Across the network can compare destinations from one selected entrance and departure with current closures versus mapped elevators open; this is not a count of all station pairs.

**Tools** imports another agency's GTFS (`stops.txt` and `pathways.txt` required) and exports a brief. **Greater Sydney, Transport for NSW** loads a prebuilt snapshot of the Transport for NSW GTFS feed (CC BY 4.0): 284 stations, 222 with mapped elevators. Other regions use the same parser through the import.

## How it uses Relate

| Surface | How it is used |
|---|---|
| **Graph model** | `Station → Point → Leg → Point` is the directed pathway graph. `Leg -[:NEEDS]-> Lift` ties every direction to the physical elevator it depends on, so one equipment notice removes every affected direction. `LiftNotice -[:CLOSES]-> Lift` replays recorded closures. `ServicePattern → DepartureTable → ServiceCalendar` adds dated departures for turnbacks. `Station → PathwayFinding` keeps source rows the import excluded, so conflicts stay inspectable. |
| **Embedded, two runtimes** | The browser uses an in-memory Relate 1.5.0 WASM graph in a worker and loads each station on demand, so the published demo runs without a database server. CLI scripts and the MCP server use the native Node binding to open [`store/mbta.rl`](store/mbta.rl), a persistent single-file copy that a reviewer can open directly. Both runtimes share Cypher for the station topology and lift dependencies. |
| **Cypher in the decision path** | Each analysis runs parameterized Cypher for the station's pathways with lift states applied, the pathways each lift carries, the closures in effect at a notice time, dated departures and the notice windows the wait-and-replan replay checks each minute. **Evidence** lists every call with its parameters, row count, Relate time and the step that issued it. |
| **Hybrid retrieval** | `SEARCH … COMBINE … USING WRRF` fuses a full-text index with a 128-dimension character n-gram vector index. It ranks the intended station or doorway first for 16 of 16 labeled queries, versus 11 of 16 for full-text alone ([results](docs/search-benchmark.json)). |
| **MCP for agents** | A read-only stdio server exposes network journeys and reach from any station entrance (`plan_network_journey`, `network_reach`), the resilient journey between stations (`plan_resilient_network_journey`), a station journey walked step by step with elevators failing on the way (`walk_station_journey`), the elevators out now and a usual-trip check against them, search, station inspection, station and network lift ranking, archived notice replay, transfer planning, repair choice, essential lifts, rail detours and the same recovery analysis the browser uses. The original database is opened read-only. For a walked journey, a separate subprocess opens a temporary copy for a transaction, reads the journey context and rolls it back; the copy is then removed. The graph decides whether a trip is possible and states it in each answer; the agent explains it rather than inferring it. |

### Inspect the persistent graph

After `npm ci`, run this from the repository root to open the bundled store read-only and list both directed pathways that depend on South Station elevator #754.

```sh
node --input-type=module -e "import { nativeGraph } from './scripts/native.mjs'; import { dependenceCypher } from './src/graph.js'; const { query } = nativeGraph('store/mbta.rl', true); console.table(query(dependenceCypher, { station: 'place-sstat' }).filter(row => row.facility === '754'));"
```

Run `npm run verify:mcp` to reproduce the South Station change through a real MCP client without a model or API key. It checks that both pathways are blocked, the detour avoids #754 and the route recomputes from the detected failure landing.

## Results

The independent station and network routing comparisons, query timings and accessibility scan were rerun on December 11, 2026. The other studies use the versions and data identified in their linked reports. The agent benchmark measures the effect of giving a model access to graph tools.

| Question | Result | Source |
|---|---|---|
| How do the covered results compare with an independent implementation? | **0 disagreements** across 8,083 projected pathways, 29,916 scenarios with zero or one closed lift, 15,988 reachable pairs under multiple closures, 4,454 minimax pairs (1.1M enumerated paths), 5,722 minimum-repair sets with route certificates, and 1,204 connectivity matrices. Native and WASM graph results were compared at 90 stations. | [verification](docs/verification.md) |
| Is the interface accessible? | axe-core 4.14 finds **no WCAG 2.0–2.2 A/AA violations** in the five views and four dialogs | [axe report](docs/axe-report.json) |
| How fast is it? | Station graph query p50 **3.05 ms** in WASM. Full recovery analysis p50 **13 ms**, p95 **84 ms**. | [verification](docs/verification.md#query-latency) |
| When an elevator closes, can riders still reach their platform? | Another doorway preserves the platform in **164 of 260** newly disconnected entrance/platform pairs across 53 recorded notices; **349 of 611** in two earlier archive windows (Oct 27 and Nov 6 feeds) | [recovery](docs/recovery.md) |
| When a platform loses every step-free exit? | Scheduled turnbacks reach the original station's street in **11 of 30** cases (**16 of 51** in the earlier windows). Waiting with the lift status rechecked each minute raises this to **17 of 30**; the shipped recovery analysis reproduces the offline replay in all 30 | [recovery](docs/recovery.md) · [time-dependent](docs/temporal.md) |
| Do the routes agree with MBTA's own elevator guidance? | Where a reroute stays inside the station, it uses an elevator MBTA's outage text names in **460 of 468** trips. Where no route remains inside the station, the dated train plan uses a named elevator in **116 of 122** rapid-transit trips | [recovery](docs/recovery.md#agreement-with-mbtas-per-elevator-guidance) |
| Which elevators matter most network-wide? | **67 of 199** mapped elevators would each, on their own, leave a platform with no step-free entrance or exit; 78 have a step-free alternative for every connection they carry | [recovery](docs/recovery.md#network-ranking) |
| Does connected context make an agent more reliable? | A local 7B model answers 100 step-free questions at 49 stations. With the current tools it scores **76**; with the earlier tools **49**, without tools **28**, with the raw pathways in the prompt **21**. The earlier tools put the time after a repair next to "no route", and the model claimed a route for **19 of 24** blocked trips. Once the graph states reachability in the answer, this falls to **2 of 24** with the same four tools; both remaining cases ask the tool about a different trip. On 64 held-out questions with new wording and structures: **43** against **25**. Without a model the tools match the independent oracle on all 164. With more tools the 7B model names the critical elevator in only 6 of 12 cases, against 12 of 12 before. A larger model, qwen2.5:14b, scores **25** of 100 without tools and **93** with the same tools (**49** of 64 held out), with 12 of 12 critical elevators and 1 of 24 blocked trips claimed. Reading loose station and place input (reported to the agent as `inputReadAs`) cuts its tool calls by more than half and failed calls by 66–76%; on a fresh set drawn after that change it scores **53** of 60 against **51**, while critical elevators fall to 8 of 12. On the latest tools, three local models score **86**, **93** and **100** of 100 (qwen2.5 7B, 14B, Qwen3.6-35B-A3B) and **45**, **54** and **62** of 64 held out; without tools the same three score **28**, **25** and **24**: the answers come from the graph, not the model's size | [agent benchmark](docs/agent-benchmark.md#second-run-2026-12-07-gpu-reachability-stated-by-the-graph) · [input reading](docs/agent-benchmark.md#input-reading-2026-12-07-gpu-qwen2514b) · [three sizes](docs/agent-benchmark.md#three-model-sizes-on-the-same-tools-2026-12-08-gpu) · [first evaluation](docs/agent-eval.md) |
| Do elevator alerts reach the riders a closure cuts off? | From 2019-02 to 2026-12, **289 of 4,878** recorded MBTA elevator alerts that strand a platform leave that platform off their stop list, and 175 name a platform that keeps a step-free route instead. All 289 are at **7 elevators**; JFK/UMass #831 alone accounts for 66, from 2019 to the alert in effect on 2026-12-07 | [alert audit](docs/alert-audit.md) |
| How often do elevator notices appear, and where? | **13,744** distinct elevator-closure alerts from Feb 2019 to 8 Dec 2026 at 249 elevators: 512 in 2019 (Feb–Dec) and 2,179 in 2025. The live view charts them by month and lists the most-noticed elevators, Haymarket #903 with 220. These count notices published, not hours out of service: the archive's closure times are not reliable enough to measure duration | [notice history](public/data/notice-history.json) · `scripts/notice-history.py` |
| Does network routing agree with an independent search? | **0 disagreements** in 360 cross-station tests at five departure times. The planner and the reference agreed on the earliest platform arrival in all 308 reachable tests and on reachability in the other 52. | [verification](docs/verification.md#limits) |
| Does planning for failure help? | A 60-second backup budget improves the worst-case time for **174 of 4,454** transfers: median **21 s** extra normally, **19 s** saved in the worst case. It does not reduce the **2,638** combinations with no step-free path. | [evaluation](docs/evaluation.md) |

## Reproduce

| Command | Checks |
|---|---|
| `npm test` | Route timing, outage dependencies and the unified recovery result |
| `npm run bench:verify` | Independent comparisons of graph projections, routing and impact (about 3 minutes) |
| `npm run bench:recovery` | Recorded-notice recovery benchmark |
| `npm run bench:search` | Full-text versus hybrid retrieval |
| `npm run bench:temporal` | [Time-dependent comparison](docs/temporal.md), and that the shipped recovery analysis reproduces it |
| `npm run bench:guidance -- 20261120.zip` | Agreement with MBTA's per-elevator outage guidance (needs the [matching GTFS archive](https://cdn.mbta.com/archive/20261120.zip)) |
| `npm run data:live` | Saves the MBTA elevator alerts in effect now as the site's fallback snapshot |
| `python scripts/notice-history.py LAMP_RT_ALERTS.parquet public/data/notice-history.json` | Monthly and yearly counts of elevator-closure notices behind the live view's history (needs `polars` and the [LAMP archive](https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet)) |
| `node scripts/alert-audit.mjs alert-stops.json` | The [alert audit](docs/alert-audit.md), from the MBTA LAMP alert archive after `python scripts/extract-alert-stops.py` |
| `node scripts/network-oracle.mjs 300` | Network journeys against the independent relaxation (about 2 minutes) |
| `node scripts/build-region.mjs <gtfs.zip> public/data/regions/greater-sydney.json "<name>" <url>` | Builds a region snapshot with the same parser as Tools → Import GTFS |
| `npm run verify:mcp` | Three end-to-end tasks and the live elevator tools through a real MCP stdio client |
| `npm run eval:agent` | Local model with and without the graph tools (needs [Ollama](https://ollama.com) and `ollama pull qwen2.5:7b`; add `--holdout` for the held-out set) |
| `node scripts/agent-runs.mjs` | Picks the recorded runs for **Agent runs** and re-runs every graph decision in the recorded logs on the native store |
| `npm run eval:benchmark -- --arm=toolsV2` | The 100-question agent benchmark, one condition per run (`modelOnly`, `rawData`, `toolsV1`, `toolsV2`), then `--summary` |
| `npm run verify:a11y` | axe-core WCAG 2.0–2.2 A/AA scan of every view and dialog after `npm run build` and `npm run preview` ([report](docs/axe-report.json)) |
| `npm run verify:browser` | All cases and views at 1366×768, 1440×900 and 1920×1080, and the live elevator view with its snapshot fallback, after `npm run build` and `npm run preview` (`npx playwright install chromium` first) |

To rebuild the graph from source data, follow the [data guide](docs/evaluation.md).

### MCP configuration

```json
{
  "mcpServers": {
    "switchstep": { "command": "node", "args": ["/absolute/path/to/Switchstep/scripts/mcp.mjs"] }
  }
}
```

Tools accept IDs or exact names. An unrecognized station, place or lift returns the valid choices so an agent can correct its next call.

The committed native `store/mbta.rl` is built from the same station, alert and timetable JSON snapshots used by the browser, including the schedule through April 3, 2027. `walk_station_journey` needs permission to create and remove a temporary database copy in the operating system's temporary directory; it does not write to the original store. If rebuilding after changing a snapshot, create a new path with `node scripts/store.mjs store/mbta-rebuilt.rl`; once that command succeeds and no process is using the store, replace `store/mbta.rl` with the rebuilt file. The builder refuses to overwrite an existing file.

| Tool | Use |
|---|---|
| `find_waypoint` | Resolve a station, entrance or platform name to IDs, optionally within one station |
| `inspect_station` | Places, lifts, recorded notices and the pathways each lift carries |
| `rank_critical_lifts` | Connections each lift closure would cut, highest first |
| `rank_network_lifts` | Every mapped lift in the network ranked by connections cut, with platforms it alone would strand |
| `plan_step_free_transfer` | Whether the trip is possible now (`status`, a one-line `answer`, `currentSeconds`), with the fastest and minimax backup routes and single-lift detours. It returns only the current situation, so no other time can be mistaken for the answer |
| `plan_after_repair` | Hypothetical only: which closed lifts must reopen and the time after they do, or that no repair helps |
| `choose_lift_repair` | With several lifts closed, which one reopened on its own restores a blocked trip |
| `list_essential_lifts` | Lifts whose outage alone would make a trip impossible |
| `replay_elevator_notice` | Closures in effect at a recorded notice and the station-wide impact |
| `plan_archived_rail_detour` | Dated detour with up to two scheduled rides; `@exit` allows any street exit |
| `elevators_out_now` | The MBTA closures in effect now applied to the graph: stranded platforms, days out, what each reopening restores, and alerts that leave out a stranded platform |
| `check_trip_now` | Whether a usual trip still works under the closures in effect now: `ok`, `slower`, `detour` (with the other doorway), `cut` or `none` |
| `plan_network_journey` | Step-free journey between two stations from a named entrance, with the lifts closed now left out |
| `network_reach` | Stations reachable step-free from an entrance within three hours, with arrival times |
| `plan_resilient_network_journey` | Journey between stations with the exact earliest worst case if an elevator fails on arrival (within the stated detour limit); names single points of failure |
| `walk_station_journey` | Applies moves, position corrections, elevator failures and repairs in order, starting from any elevators already out, replans from the rider's position after each, and returns the timeline, plan, fallbacks, refused moves and context graph |
| `recover_step_free_journey` | Ranked recovery options from a closure, notice or surprise failure (station reroute, other doorway, rail turnback, and wait-and-replan for recorded notices), with official assistance links |

## Scope

Times come from published GTFS pathways, scheduled runs and a stated walking pace (0.9 m/s by default). The 3D model is the whole mapped station, the same in every view of it, built from pathway coordinates with schematic floor spacing; only the routes drawn on it change. Routes, levels, elevators and outages come from GTFS; the scenery around them (streets, buildings, trains, tracks) is schematic and labelled so. GTFS leaves many junctions without coordinates; Switchstep places each one from the mapped points it connects to, on its own GTFS level. When the route's elevators have no coordinates, the station is laid out from its GTFS levels and pathway lengths instead, and the view says so; no coordinates are invented. Recorded and live alerts are agency advisories, not measured outages. Riders' reports are unmoderated public posts. The Greater Sydney region is a snapshot of the GTFS feed and does not show live alerts. GTFS does not map the street between separate entrances, so options that change doorway say so. Switchstep has not been tested with riders. For travel today, use [MBTA elevator alerts](https://www.mbta.com/alerts/access).

GTFS wheelchair flags and inherited station values determine which entrance and platform endpoints are eligible. Stairways and explicitly inaccessible endpoints are excluded; a missing elevator ID may be represented by an inferred pathway pair. A reported slope is retained as feed data but is not evaluated against a mobility-specific threshold; absent slope, missing timings and unmapped facilities are not confirmation of safe access.

## Data, libraries and AI disclosure

- Station and alert data provided by MassDOT / MBTA under the [MassDOT Developer's License Agreement](https://www.mass.gov/doc/developers-license-agreement-11132009/download). Switchstep is an independent project.
- Greater Sydney region data comes from [Transport for NSW Timetables Complete GTFS](https://www.data.nsw.gov.au/data/en/dataset/2-timetables-complete-gtfs), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Switchstep transforms its stop and pathway records into a static routing graph. The app shows the source attribution.
- Relate native and WASM use Apache-2.0. Three.js, the Model Context Protocol TypeScript SDK, Vite, fflate, Papa Parse and Zod use MIT. Manrope uses the SIL Open Font License. Optional data extraction uses Polars under MIT. The optional agent evaluation uses Ollama (MIT) and Qwen2.5 7B and 14B Instruct and Qwen3.6-35B-A3B (Apache-2.0).
- Codex substantially assisted competition research, design, implementation and verification. Claude Code assisted the light-theme redesign, the independent verification suite, the query evidence view, in-scene closures, the agent evaluations, time-dependent recovery in the product, the MBTA guidance comparison, the network ranking, the live elevator view and the alert audit. Runtime search and routing use local deterministic algorithms; the agent evaluation runs a local open-weight model and is not part of the app. No code from the participant's previous projects or competition entries was incorporated.
- The application's source code uses the [MIT License](LICENSE). Public transit data retains its separate terms.
