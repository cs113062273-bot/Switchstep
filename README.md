# Switchstep

**When an elevator fails, find the step-free way out and see which repair restores access.**

[Live demo](https://cs113062273-bot.github.io/Switchstep/) · [Verification](docs/verification.md) · [Recovery study](docs/recovery.md) · [Agent benchmark](docs/agent-benchmark.md) · [Alert audit](docs/alert-audit.md)

Switchstep turns MBTA station pathways, elevator alerts and timetables into a Relate graph. Riders can explore step-free routes and rehearse failures; operators can inspect affected connections and repairs; agents can query the same graph through MCP. The browser demo runs Relate WASM locally, without a database server.

## Try the demo

1. Open the [live demo](https://cs113062273-bot.github.io/Switchstep/) at South Station and select **Replay elevator failure**. Follow the rider's detour after elevator #754 fails.
2. Open **Evidence** to inspect the Cypher queries and pathways behind the result.
3. In **Examples**, select **Rail turnback recovery** to explore an alternative using the published timetable. **Elevators out now** applies current MBTA alerts; **Across the network** plans between stations.

In the modeled South Station example, the original route takes 6m 47s, a backup 7m 06s, and discovering the failure at the elevator makes the trip 16m 44s. These are modeled results, not live travel advice.

## Explore the scenarios

| Scenario | What to inspect |
|---|---|
| **Surprise elevator failure** · South Station | Replay the failure at #754. Compare the detour from the landing with the backup route in **Risk analysis**. |
| **Multiple elevator closures** · Government Center | Open **Impact** to see which entrance–platform connections remain and what each repair restores. |
| **Rail turnback recovery** · Revere Beach | Open **Recovery** to follow a scheduled ride to Wonderland and back, exiting via #884 in 13m 21s. |
| **Historical elevator outage** · South Station | Inspect the archived #926 closure and the other doorways that still reach the platform. |
| **Conflicting accessibility records** · Copley | Compare the elevator notice and the GTFS accessibility record in **Evidence**. |
| **Wait for a reopened lift** · Community College | Replay the archived outage and see the minute-by-minute status checks in **Recovery**. |

In **Walk it live**, move the rider through the station or fail an elevator on arrival. Switchstep replans from the rider's current position, retains the walked path and shows available fallbacks. Open **Connected context** to inspect the current journey, its events and affected places in the graph. **Tools** can import another GTFS feed; a Greater Sydney snapshot is included.

## Run locally

Requires Node.js 22 or later.

```sh
git clone https://github.com/cs113062273-bot/Switchstep.git
cd Switchstep
npm ci
npm run dev
```

Open http://127.0.0.1:5173. Use `npm test` for the automated tests and `npm run build` for a production build.

## How it works

- **Graph:** stations contain points and directed pathway legs; relationships connect legs to the elevators they need. Notices, services and journey events add outage, timetable and trip context.
- **Routing and recovery:** Cypher projects accessible pathways and their dependencies; shared JavaScript algorithms find routes, compare failures and rank repairs. The Evidence view shows the queries and results.
- **Two runtimes:** the app loads the graph into a browser worker using Relate WASM. The CLI and read-only MCP server use the native Relate binding and the bundled `store/mbta.rl`.
- **Search:** Relate hybrid search combines full-text and vector retrieval for station and doorway names.

The graph connects `Station` to `Point` and directed `Leg` nodes, with `NEEDS` relationships to each `Lift`. A closure therefore removes every pathway direction that depends on the affected elevator. Journey events link failures and repairs to lifts and places, while timetable nodes provide dated departures for rail recovery. The routing algorithms operate on the projected graph; the Evidence view distinguishes their decisions from the Cypher queries that supply the data.

## How it uses Relate

- **Mode: single file.** The native CLI and MCP server open the committed `store/mbta.rl` read-only (`Database.open(path, { readOnly })`). This file is the persistent graph judges can inspect.
- **Browser:** the app builds the same graph in memory in a worker with Relate WASM (`new RelateDb`). Nothing is stored there; it is rebuilt from the bundled snapshots on each load.
- **Why a single file:** one 39 MB file ships with the repo, so a clone runs the MCP tools and benchmarks with no database server or setup, and the browser and native runtimes answer from the same data.

## Verify the results

The [independent verification](docs/verification.md) reports no disagreements in the covered station and network routing comparisons, including 29,916 zero-or-one-closure scenarios and 360 cross-station cases. The [recovery study](docs/recovery.md), [agent benchmark](docs/agent-benchmark.md), and [alert audit](docs/alert-audit.md) describe their data, results and limitations. Recorded benchmark results are included so the claims can be inspected.

| Command | Purpose |
|---|---|
| `npm test` | Automated routing, outage and recovery tests |
| `npm run bench:verify` | Independent graph and routing comparisons |
| `npm run bench:temporal` | Compare time-dependent replay with recovery analysis |
| `npm run verify:mcp` | Exercise the MCP server through a client |
| `npm run bench:search` | Compare full-text and hybrid search |

The recovery study found an alternative doorway for 164 of 260 newly disconnected entrance–platform pairs across 53 recorded notices. In the agent benchmark, the current tools produced 86, 93 and 100 correct answers out of 100 for the three tested local models; their model-only scores were 28, 25 and 24. The reports describe the datasets, conditions and held-out results.

More reproduction details and data preparation instructions are in [evaluation](docs/evaluation.md), [verification](docs/verification.md), and the linked studies.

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
| `plan_network_repairs` | With the closures in effect now, which elevators to reopen first (up to five together) to restore the most stranded platforms network-wide |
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
