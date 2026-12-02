# Switchstep

**Step-free station transfers with a backup from the place an elevator fails.**

A rider can compare the fastest transfer with a route that limits the worst modeled detour under one surprise lift closure. A transit support operator can apply a recorded notice, identify affected entrances and platforms, and see which lift to restore first.

## Try it

Install Node.js 22 or later, then run from this directory.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). The browser loads the supplied station data and runs Relate inside a Web Worker. The local web server serves files. No database server, account, model download, API key or GPU is needed.

1. **South Station.** Choose **Replay #754 outage** to trace the detour in the interactive 3D station model. If you find the outage at the landing, the fastest route plus backtracking takes **16m 44s** from the original entrance. The alternative avoids #754 and takes **7m 06s**, **19 seconds** more than the fastest route with everything open. Open **Elapsed time** to compare timing, **Directions** to inspect the backtrack and **Evidence** to check the pathway IDs.
2. **Nov 28 MBTA notice.** Apply the archived notice for elevator #926. **Station impact** identifies 60 directed connections lost under the archived conditions. Choose an alternative entrance to preserve the destination platform. **Evidence** gives the original MBTA directions and the notice window.
3. **Government Center.** With two plaza lifts closed, the selected entrance-to-platform transfer is disconnected. Opening either identified lift restores it. **Reset closures** puts both lifts back into the routing graph.
4. Press **/** and search for `Downtwn Crosing` or `Franklin St`. **Import GTFS** accepts a local ZIP with `stops.txt` and `pathways.txt`. A compatible feed can supply `levels.txt`, `facilities.txt` and `feed_info.txt` for extra detail. The import stays in the browser tab.
5. **Revere Beach rail detour.** The archived #885 outage removes every mapped exit from the Wonderland-bound platform. The scheduled detour changes direction at Wonderland, returns to Revere Beach on the opposite platform, and reaches the street via #884 in **13m 21s**. Trace the rides on the line diagram and compare against the original MBTA directions in **Evidence**.
6. **Copley data conflict.** Compare the archived notice recommending elevator #976 with the GTFS records that mark the connected Boylston Street entrance inaccessible. Switchstep displays the excluded directed rows and keeps them outside routing.

**Import MBTA alert JSON** applies a downloaded [MBTA Enhanced GTFS-Realtime snapshot](https://cdn.mbta.com/realtime/Alerts_enhanced.json) to the matching station layout. Each active notice is matched by facility ID in Relate. The evidence view shows the feed timestamp and the matched notices. The file stays in the browser.

**Copy scenario** preserves sample endpoints, closures, pace, timing budget and replay selection in the URL. **Export brief** downloads a Markdown report with timings, transfer legs and the archive record when relevant.

## How it uses Relate

| Surface | How it is used |
|---|---|
| **Embedded mode** | The desktop app uses Relate 1.5.0 WASM in a worker. The native CLI scripts and MCP tools use the Relate Node binding in-process. |
| **Single file** | [`store/mbta.rl`](store/mbta.rl) is the inspectable persistent store. The browser uses in-memory mode and lazily loads each selected station. Both surfaces use the same Cypher schema and projection. |
| **Cypher** | `Station → Point → Leg → Point` gives the directed station graph. `Leg → Lift` binds related directions to physical assets. `LiftNotice → Lift` resolves archived closures. `ServicePattern → Point` and `ServicePattern → DepartureTable → ServiceCalendar` combine station access with dated departures. `Station → PathwayFinding` preserves excluded source rows for advisory comparisons. |
| **Hybrid retrieval** | Relate combines its full-text index with a 128-dimensional character n-gram index using weighted reciprocal rank fusion. This resolves typed stop names, directions and signs, including spelling errors. Routing starts from selected waypoint IDs. |
| **MCP** | A read-only stdio server exposes waypoint search, equipment evidence, archived notice replay, transfer certificates and scheduled rail detours. |

To inspect or rebuild the graph, use the [data and evaluation guide](docs/evaluation.md). To build a static version, run `npm run build`. Serve the resulting `dist/` directory over HTTP.

### MCP configuration

Use absolute paths to Node and the script if the host runs from a different working directory.

```json
{
  "mcpServers": {
    "switchstep": {
      "command": "node",
      "args": ["/absolute/path/to/Switchstep/scripts/mcp.mjs"]
    }
  }
}
```

Use `find_waypoint` to resolve locations and `inspect_station` to read lift IDs and notice entries. `plan_step_free_transfer` accepts `station`, `from`, `to`, optional `closed` lift IDs and `extraSeconds`. `replay_elevator_notice` returns the closure set and station-wide connectivity at the beginning of the selected recorded notice.

`plan_archived_rail_detour` accepts a notice entry, mapped origin and destination. Pass `@exit` to keep the station fixed while allowing any mapped street exit. It returns scheduled rides, between-platform legs and source advisory text.

## Evidence and scope

Across **4,454 reachable directed transfers at stations with mapped lifts**, the 60-second budget improves the worst modeled completion time for **174**. Median added normal travel time is **21 seconds** and median worst-case time saved among those improved transfers is **19 seconds**. Both the fastest-plus-replan baseline and the proposed policy have **2,638** stranded cases in **24,212** transfer/lift combinations. In the published-notice replay, **33 of 53** windows disconnect at least one mapped transfer and **52** still have at least one connection. [Methods, controls and limitations](docs/evaluation.md)

Across those notices, another doorway preserves the platform in **164 of 260** newly disconnected entrance/platform pairs. Of **30** platform-outage combinations that lose every mapped station exit, scheduled turnbacks reach the original station's street in **11**. The scheduled planner matches the advisory's turnback station and named equipment when present in **3 of 7** independently transcribed advisory cases. Three have another modeled route and one remains unresolved. [Recovery benchmark](docs/recovery.md)

The same algorithms recover **349 of 611** blocked doorway/platform pairs and **16 of 51** platform/window cases in two additional, non-overlapping archive windows from the same agency. [Additional data and reproduction](docs/recovery.md#other-archive-windows)

Times use the supplied GTFS, scheduled runs and transparent station walking estimates. The 3D model uses pathway coordinates with schematic floor separation. Recorded alerts are agency advisory windows. For present-day travel, consult [MBTA active elevator alerts](https://www.mbta.com/alerts/access).

## Data, libraries and AI disclosure

- Station and alert data provided by MassDOT / MBTA under the [MassDOT Developer's License Agreement](https://www.mass.gov/doc/developers-license-agreement-11132009/download). The app renders documented source data with its assumptions. Switchstep is an independent project.
- Relate native and WASM use Apache-2.0. Three.js, the Model Context Protocol TypeScript SDK, Vite, fflate, Papa Parse and Zod use MIT. Manrope uses the SIL Open Font License. Optional data extraction uses Polars under MIT.
- Codex substantially assisted competition research, design, implementation and verification. Runtime search and routing use local deterministic algorithms. No code from the participant's previous projects or competition entries was incorporated.
- The application's source code uses the [MIT License](LICENSE). Public transit data retains its separate terms.
