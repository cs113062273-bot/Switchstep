# Switchstep

**When an elevator fails, find the step-free way out, see what the station lost, and know which repair restores it.**

Switchstep turns MBTA station pathways, elevators, recorded closure notices and timetables into a Relate graph. Every answer comes from that graph:

- **Riders** replay an elevator failure from the landing where they discover it and compare station reroutes, other doorways and scheduled train turnbacks.
- **Operators** close or reopen any lift from the 3D station or the Impact view and see which entrance–platform connections are lost, which lifts carry the most connections and the smallest set of repairs that reconnects a journey.
- **Reviewers** open **Evidence** to see the directed pathways behind a result and the Cypher, parameters, rows and Relate time that produced it.

[Live demo](https://cs113062273-bot.github.io/Switchstep/) · [Independent verification](docs/verification.md) · [Recovery benchmark](docs/recovery.md) · [Agent evaluation](docs/agent-eval.md)

## Try it

Open the [live demo](https://cs113062273-bot.github.io/Switchstep/), or run it locally with Node.js 22 or later:

```sh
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

**Try a closure yourself:** in **Station**, select an elevator marker and choose **Close lift**, or select a lift in **Impact** and use **Close**. The route, recovery options, risk frontier, connectivity matrix and query evidence all recompute from the graph.

Press **/** to search any of 90 stations, entrances or platforms; misspellings work (`downtwn crossng`). **Outage scenario** applies a simulation, an archived notice or an imported MBTA alert snapshot. **Tools** imports another agency's GTFS (`stops.txt` and `pathways.txt` required) and exports a brief.

## How it uses Relate

| Surface | How it is used |
|---|---|
| **Graph model** | `Station → Point → Leg → Point` is the directed pathway graph. `Leg -[:NEEDS]-> Lift` ties every direction to the physical elevator it depends on, so one equipment notice removes every affected direction. `LiftNotice -[:CLOSES]-> Lift` replays recorded closures. `ServicePattern → DepartureTable → ServiceCalendar` adds dated departures for turnbacks. `Station → PathwayFinding` keeps source rows the import excluded, so conflicts stay inspectable. |
| **Embedded, two runtimes** | The browser runs Relate 1.5.0 WASM in a worker and loads each station on demand. CLI scripts and the MCP server open the single-file store [`store/mbta.rl`](store/mbta.rl) through the native Node binding. Both use the same Cypher, and verification finds no differences between them. |
| **Cypher in the decision path** | Each analysis runs parameterized Cypher for the station's pathways with lift states applied, the pathways each lift carries and the closures in effect at a notice time. **Evidence** lists those calls with their parameters, row counts and Relate time. |
| **Hybrid retrieval** | `SEARCH … COMBINE … USING WRRF` fuses a full-text index with a 128-dimension character n-gram vector index. It ranks the intended station or doorway first for 16 of 16 labeled queries, versus 11 of 16 for full-text alone ([results](docs/search-benchmark.json)). |
| **MCP for agents** | A read-only stdio server exposes search, station inspection, critical-lift ranking, archived notice replay, transfer planning, rail detours and the same recovery analysis the browser uses. |

## Results

| Question | Result | Source |
|---|---|---|
| Does every result match an independent implementation? | **0 disagreements**: 8,083 projected pathways, 29,916 routing scenarios, 4,454 minimax pairs (1.1M enumerated paths), 5,722 minimum-repair cases, 199 lift impact counts, native vs WASM on 90 stations | [verification](docs/verification.md) |
| How fast is it? | Station graph query p50 **2.8 ms** in WASM; full recovery analysis p50 **13 ms**, p95 **91 ms** | [verification](docs/verification.md#query-latency) |
| When an elevator closes, can riders still reach their platform? | Another doorway preserves the platform in **164 of 260** newly disconnected entrance/platform pairs across 53 recorded notices; **349 of 611** in two later archive windows | [recovery](docs/recovery.md) |
| When a platform loses every step-free exit? | Scheduled turnbacks reach the original station's street in **11 of 30** cases (**16 of 51** in later windows) | [recovery](docs/recovery.md) |
| Do the MCP tools help an agent answer? | A local 7B model answers **25 of 27** held-out questions with the tools, **11 of 27** without them and **16 of 27** with the first version of the tools. Without tools it gave a correct travel time for 1 of 12 reachable trips. | [agent evaluation](docs/agent-eval.md) |
| Does planning for failure help? | A 60-second backup budget improves the worst-case time for **174 of 4,454** transfers: median **21 s** extra normally, **19 s** saved in the worst case. It does not reduce the **2,638** combinations with no step-free path. | [evaluation](docs/evaluation.md) |

## Reproduce

| Command | Checks |
|---|---|
| `npm test` | Route timing, outage dependencies and the unified recovery result |
| `npm run bench:verify` | Everything in the first two result rows (about 3 minutes) |
| `npm run bench:recovery` | Recorded-notice recovery benchmark |
| `npm run bench:search` | Full-text versus hybrid retrieval |
| `npm run bench:temporal` | [Time-dependent comparison](docs/temporal.md) |
| `npm run verify:mcp` | Three end-to-end tasks through a real MCP stdio client |
| `npm run eval:agent` | Local model with and without the graph tools (needs [Ollama](https://ollama.com) and `ollama pull qwen2.5:7b`; add `--holdout` for the held-out set) |
| `npm run verify:browser` | All cases and views at 1366×768, 1440×900 and 1920×1080 after `npm run build` and `npm run preview` (`npx playwright install chromium` first) |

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

| Tool | Use |
|---|---|
| `find_waypoint` | Resolve a station, entrance or platform name to IDs, optionally within one station |
| `inspect_station` | Places, lifts, recorded notices and the pathways each lift carries |
| `rank_critical_lifts` | Connections each lift closure would cut, highest first |
| `plan_step_free_transfer` | Fastest and minimax backup routes, single-lift detours and the minimum repair set when blocked |
| `replay_elevator_notice` | Closures in effect at a recorded notice and the station-wide impact |
| `plan_archived_rail_detour` | Dated detour with up to two scheduled rides; `@exit` allows any street exit |
| `recover_step_free_journey` | Ranked recovery options from a closure, notice or surprise failure, with official assistance links |

## Scope

Times come from published GTFS pathways, scheduled runs and a stated walking pace (0.9 m/s by default). The 3D model uses pathway coordinates with schematic floor spacing. Recorded alerts are agency advisory windows, not measured outages. GTFS does not map the street between separate entrances, so options that change doorway say so. Switchstep has not been tested with riders. For travel today, use [MBTA elevator alerts](https://www.mbta.com/alerts/access).

## Data, libraries and AI disclosure

- Station and alert data provided by MassDOT / MBTA under the [MassDOT Developer's License Agreement](https://www.mass.gov/doc/developers-license-agreement-11132009/download). Switchstep is an independent project.
- Relate native and WASM use Apache-2.0. Three.js, the Model Context Protocol TypeScript SDK, Vite, fflate, Papa Parse and Zod use MIT. Manrope uses the SIL Open Font License. Optional data extraction uses Polars under MIT. The optional agent evaluation uses Ollama (MIT) and Qwen2.5 7B Instruct (Apache-2.0).
- Codex substantially assisted competition research, design, implementation and verification. Claude Code assisted the light-theme redesign, the independent verification suite, the query evidence view, in-scene closures and the agent evaluation. Runtime search and routing use local deterministic algorithms; the agent evaluation runs a local open-weight model and is not part of the app. No code from the participant's previous projects or competition entries was incorporated.
- The application's source code uses the [MIT License](LICENSE). Public transit data retains its separate terms.
