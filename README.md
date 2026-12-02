# Switchstep

**Recover a step-free journey when an elevator fails.**

A rider can replay an elevator failure from the point of discovery and compare station reroutes, alternate entrances and exits, and scheduled train turnbacks. An operator can apply recorded notices, see which directed pathways depend on each lift, and inspect which entrances and platforms lose connectivity.

## Try it

Open the [working demo](https://cs113062273-bot.github.io/Switchstep/). For a local copy, install Node.js 22 or later and run from this directory.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). The browser loads the supplied station data and runs Relate inside a Web Worker. The local web server serves files. No database server, account, model download, API key or GPU is needed.

Open **Examples** to load a prepared journey from **Simulated disruptions** or **Recorded MBTA incidents**. Loading an example keeps your current view. **Resume** restores the saved workspace. **Reset example** reloads the preset journey, outage, routing preferences and presentation. Move between **Station**, **Recovery**, **Risk analysis**, **Impact**, and **Evidence** in the navigation.

| Scenario | What to try |
|---|---|
| **Surprise elevator failure** · South Station | In **Station**, select **Replay elevator failure** to discover the simulated #754 outage at the landing. The detour takes **16m 44s** from departure, including **4m 49s elapsed** and **11m 55s remaining**. In **Risk analysis**, select a point to preview the route, then select **Use this route** to apply its backup time budget. The backup takes **7m 06s**, 19 seconds more than the normal fastest route. |
| **Station reroute** · Downtown Crossing | Open **Recovery** and compare the mapped options with #999 closed. Select a direction step and use **Show 3D** and **Focus selection** to inspect the selected pathway. |
| **Multiple elevator closures** · Government Center | Open **Impact** to see which connections remain after the two plaza lifts close. Select a lift and switch between **Entrance → Platform** and **Platform → Exit**. The totals labeled **All directed endpoint pairs** include more types of connections. To reopen the modeled lifts, open **Outage scenario**, select **Reset closures**, then **Apply outage**. |
| **Historical elevator outage** · South Station, Nov 28 | **Impact** shows 60 directed connections lost under the archived #926 conditions. **Recovery** shows alternate entrances that preserve the destination platform. Their times cover the mapped portion. The street connection requires separate time. |
| **Rail turnback recovery** · Revere Beach | Select the case, then open **Recovery**. The scheduled turnback changes direction at Wonderland, returns to Revere Beach, and reaches the street via #884 in **13m 21s**. Use **Trace journey** to follow those stages. |
| **Conflicting accessibility records** · Copley | Open **Evidence** to compare the notice citing #976 with the GTFS accessibility record for the Boylston Street entrance. The graph shows why the two directed pathways are excluded. |

**Station** offers **3D** and **Elapsed time**. When the route cannot be drawn in 3D, **Route diagram** opens in place with mapped stops, elevators, travel times and outage replay chapters. In 3D, use the floor selector or **Exploded / Stacked** to inspect levels, **Pan** to move the view, **Fit** to restore the framing, and **Enlarge view** for more space. Select an elevator marker to inspect it, then choose **Focus lift** if you want to center it.

Select the current station on the journey bar, or press **/** to open **Find station**. Try `Aquarium` or `Franklin St`. Click **Open station** to change stations or **Start here** to set the origin. You can also use the arrow keys and **Enter**.

Select **From**, **To**, or **Edit journey** to change endpoints. Use **Outage scenario** to apply a simulation, archived notice, or imported equipment status. **Risk analysis** offers a **Backup time budget** control. **Tools** groups routing preferences, **Copy scenario** and **Export brief**, and data imports (**Import GTFS** and **Import MBTA alert JSON** for MBTA layouts). A GTFS ZIP needs `stops.txt` and `pathways.txt`. `levels.txt`, `facilities.txt` and `feed_info.txt` add detail. The [MBTA Enhanced GTFS-Realtime snapshot](https://cdn.mbta.com/realtime/Alerts_enhanced.json) must match the loaded layout. Both imports stay in the browser. **Evidence** shows the selected Recovery route or Risk preview alongside its graph dependencies and source records.

## How it uses Relate

| Surface | How it is used |
|---|---|
| **Embedded mode** | The desktop app uses Relate 1.5.0 WASM in a worker. The native CLI scripts and MCP tools use the Relate Node binding in-process. |
| **Single file** | [`store/mbta.rl`](store/mbta.rl) is the inspectable persistent store. The browser uses in-memory mode and lazily loads each selected station. Both surfaces use the same Cypher schema and projection. |
| **Cypher** | `Station → Point → Leg → Point` gives the directed station graph. `Leg → Lift` binds related directions to physical assets. `LiftNotice → Lift` resolves archived closures. `ServicePattern → Point` and `ServicePattern → DepartureTable → ServiceCalendar` combine station access with dated departures. `Station → PathwayFinding` preserves excluded source rows for advisory comparisons. |
| **Hybrid retrieval** | Relate combines its full-text index with a 128-dimensional character n-gram index using weighted reciprocal rank fusion. The CLI benchmark measures exact and misspelled station and doorway queries. The browser shows matches grouped as stations, entrances and platforms, and routing starts from the selected waypoint IDs. |
| **MCP** | A read-only stdio server exposes search, equipment evidence, archived notice replay and the same recovery analysis that powers the browser. |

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

`recover_step_free_journey` accepts the same journey with optional `closed` lift IDs, an archived `entry`, or a `failure` edge ID from `plan_step_free_transfer`. It returns the passenger's current point, the effective blocked pathways, ranked mapped options, the time/risk frontier, and official assistance links when available. The ranking favors the original destination, then shorter modeled time. Alternative street-side endpoints require separate confirmation of the outdoor connection.

## Verify

- `npm test` checks route timing, outage dependencies, and the unified recovery result.
- `npm run verify:mcp` runs three end-to-end tasks through a real stdio client, including the Revere Beach turnback and the Copley source conflict.
- `npm run bench:switching -- http://127.0.0.1:4173/` measures click-to-ready latency and cancelled worker requests.
- `npm run bench:temporal` reproduces the [archived time-dependent comparison](docs/temporal.md).
- `npm run bench:search` compares Relate full-text and hybrid retrieval over 16 labeled station and doorway queries. Hybrid finds the intended result first for 16/16 queries, compared with 11/16 for full-text. All five differences are spelling-error queries in this small comparison. [Query-level results](docs/search-benchmark.json)
- Run `npx playwright install chromium` and `npm run preview` after building, then run `npm run verify:browser` in another terminal. The check covers 1366×768, 1440×900, and 1920×1080 and saves screenshots in `artifacts/`. Pass a URL after `--` to check a deployment with this interface. The Pages workflow runs this check on the production build before deployment.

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
