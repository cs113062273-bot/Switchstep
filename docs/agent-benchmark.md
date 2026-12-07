# Agent benchmark

A second, larger test of whether an agent answers step-free questions better with Switchstep's MCP tools. It uses new questions, new wording, a stronger baseline and an answer key that shares no code with the product. The first evaluation ([agent-eval](agent-eval.md)) is left as it was.

## Setup

| | |
|---|---|
| Questions | 100 at 49 MBTA stations with at least two elevators and at most 260 pathways, seed 20261210. None of the wording templates was used while the tools were being changed. |
| Answer key | [`scripts/oracle.mjs`](../scripts/oracle.mjs) reads the raw station JSON and runs its own shortest-path search. It shares no code with Relate, `routing.js` or the MCP server. |
| Model | `qwen2.5:7b` through Ollama, temperature 0, seed 7, 16,384-token context, at most 768 tokens per reply, up to 10 tool rounds |
| Hardware | CPU only (Intel i5-13400F, `num_gpu 0`). The GPU was in use by another project. |
| Scoring | The last `ANSWER:` line, as in the first evaluation. Reachability needs the right yes/no and, if yes, a time within max(30 s, 15%) of the key. Lift questions need the exact number; list questions need the exact set or `NONE`. |

| Question type | Count | What it asks |
|---|---:|---|
| Reachability, one elevator closed | 32 | Can a wheelchair user get from a named entrance to a named platform, and in how many seconds? Half are reachable (always slower than normal), half are not. |
| Reachability, two elevators closed | 16 | The same with two closures |
| Critical elevator | 12 | Which single elevator's outage breaks the most entrance/platform connections? Only stations with one clear top elevator qualify; 12 of the 16 planned questions found one. |
| Repair choice | 20 | Two elevators are out and a trip is blocked; which one reopened restores it? |
| Essential elevators | 20 | Which elevators, each on its own, would make a trip impossible? 14 have at least one, 6 have none. |

Four conditions, same model and prompts:

| Condition | What the model gets |
|---|---|
| Model only | The question |
| Raw data | The question plus the station's places, elevators and every directed pathway with its seconds and elevator, as text |
| First tools | `find_waypoint`, `inspect_station`, `plan_step_free_transfer` and `rank_critical_lifts` from `scripts/mcp.mjs` at commit `334ee0d` |
| Current tools | The same four tools from `scripts/mcp.mjs` at commit `e830ddd` (called "earlier tools" in the second run) |

## Second run (2026-12-07, GPU): reachability stated by the graph

The first run found that the tools made the model worse at saying "no". `plan_step_free_transfer` returned `fastest: null` for a blocked trip, but also the time the trip would take after the closed lifts reopened, and the model reported that time as the answer. The output was changed so that no time from another situation appears next to the current answer:

- `plan_step_free_transfer` returns `status` (`REACHABLE` or `UNREACHABLE`, decided by the graph), a one-line `answer` and `currentSeconds` (null when blocked). The repaired time, the per-lift outcomes (`liftImpacts`, which carried the time with a closed lift reopened) and other doorways' routes were removed from it.
- `plan_after_repair` returns the repair what-if, marked hypothetical: `NO_REPAIR_NEEDED`, `RESTORED_AFTER_REPAIR` with the fewest lifts to reopen and the time afterwards, or `NEVER_REACHABLE` when no step-free route exists even with every lift working.
- `choose_lift_repair` and `list_essential_lifts` answer the two question types that stayed low in every condition.

### Conditions

All seven conditions were re-run on the same GPU (RTX 4070 SUPER, `num_gpu 99`), so no comparison mixes hardware. The CPU results above are kept as they were.

| Condition | Tools offered |
|---|---|
| Model only, Raw data, First tools | As in the first run |
| Earlier tools | The four tools at `e830ddd` (the first run's "current tools") |
| Schema only | The same four tools with only the new output of `plan_step_free_transfer` |
| + repair tool | Schema only plus `plan_after_repair` |
| New tools | + repair tool plus `choose_lift_repair` and `list_essential_lifts` |

The three last rows separate the effect of the output change, the repair tool and the two question-specific tools.

### Holdout

A second set of 64 questions at 38 stations ([`--holdout`](../scripts/agent-benchmark.mjs), seed 20261207) uses new wording and question structures none of the tools was changed against: leaving a station (platform to street, 23), three elevators closed (9), trips no repair can restore (4), which closed elevators each restore a trip, as a list that may be empty (16), and essential elevators when leaving (12). Three structures came out short of their target (11 of 12 reachable exits, 3 of 6 reachable three-closure trips, 4 of 6 no-repair trips) because the eligible stations had too few such cases.

### Results

| Original 100 | Model only | Raw data | First tools | Earlier tools | Schema only | + repair tool | **New tools** |
|---|---:|---:|---:|---:|---:|---:|---:|
| **All questions** | 28 | 21 | 33 | 49 | 62 | 64 | **76** |
| Blocked trips answered "no" (of 24) | 11 | 4 | 2 | 3 | 19 | 21 | **20** |
| · claimed a route anyway | 9 | 8 | 19 | 19 | 2 | 2 | **2** |
| Reachable trips, right time (of 24) | 1 | 0 | 3 | 17 | 19 | 17 | 17 |
| Critical elevator (of 12) | 0 | 5 | 12 | 12 | 11 | 10 | **6** |
| Repair choice (of 20) | 10 | 8 | 9 | 10 | 8 | 10 | **17** |
| Essential elevators (of 20) | 6 | 4 | 7 | 7 | 5 | 6 | **16** |
| No final answer line | 20 | 21 | 9 | 9 | 12 | 13 | 14 |
| · of which repetition aborts | 0 | 0 | 0 | 6 | 10 | 10 | 7 |
| Unsupported claims | 11 | 11 | 20 | 24 | 6 | 8 | 3 |
| Tool calls (errors) | — | — | 557 (316) | 245 (101) | 262 (105) | 269 (111) | 286 (131) |

| Holdout 64 | Model only | Raw data | First tools | Earlier tools | Schema only | + repair tool | **New tools** |
|---|---:|---:|---:|---:|---:|---:|---:|
| **All questions** | 19 | 4 | 16 | 25 | 33 | 33 | **43** |
| Blocked trips answered "no" (of 22) | 9 | 1 | 6 | 8 | 15 | 14 | 15 |
| · claimed a route anyway | 12 | 7 | 10 | 11 | 5 | 4 | 6 |
| Reachable trips, right time (of 14) | 0 | 1 | 1 | 7 | 10 | 10 | 8 |
| Which closed lifts restore (of 16) | 6 | 2 | 6 | 5 | 5 | 6 | **13** |
| Essential elevators, leaving (of 12) | 4 | 0 | 3 | 5 | 3 | 3 | 7 |
| No final answer line | 9 | 23 | 11 | 4 | 3 | 6 | 5 |
| · of which repetition aborts | 0 | 0 | 0 | 3 | 3 | 3 | 4 |

Without any model, the tools match the independent oracle on all 100 original and all 64 holdout questions (`--tools-check`), and `plan_after_repair` returns the oracle's status, fewest reopenings and time in every reachability question (38 no repair needed, 42 restored, 4 never reachable). These are the tools' answers, not the agent's.

What the numbers show:

- **Stating reachability in the output fixed the false "yes".** With the earlier tools the model claimed a route for 19 of 24 blocked trips. The output change alone brought this to 2 of 24, and the total from 49 to 62, with the same four tools. On the holdout it fell from 11 to 5 of 22.
- **The remaining false "yes" answers are about a different trip.** In all 2 original and 6 holdout cases with the new tools, the model's last successful call asked about other places (another station, other doorways, `@exit`) or dropped the closed lift, and the tool answered that question correctly. The model never reported a repaired time as a current one.
- **The two question-specific tools account for most of the rest.** Repair choice rose from 10 to 17 of 20, essential elevators from 6 to 16 of 20, and the holdout's list of restoring lifts from 6 to 13 of 16.
- **Negative result: more tools hurt the critical-elevator questions.** With the new tools the model named the critical elevator in 6 of 12, against 12 of 12 with the earlier tools. In the failures it called `choose_lift_repair` repeatedly instead of `rank_critical_lifts`. This was found in this run and has not been changed or retested.
- **Leaving a station is harder than entering for the new tools.** Of 23 exit trips the schema-only condition answered 16 and the new tools 12. In 9 of the new tools' 11 misses the model asked about a different trip: any exit (`@exit`) instead of the named one, another doorway or another station; in the other 2 it gave no answer.
- **Strict scoring changed nothing.** A reply also counts as wrong if a sentence before its answer claims a route for a blocked trip or denies one for a reachable trip (conditional sentences excluded). No reply was flagged: the median reply is 13 characters, usually just the answer line.

How these runs were made: 2026-12-07 12:09–12:49 (UTC+8), one condition after another, qwen2.5:7b on the GPU, temperature 0, seed 7, the same prompts and scoring as the first run. Every tool call is stored with the exact text the model received, and every reply in full. When Ollama aborted a reply for repeating tokens, the question was scored as unanswered without retrying, since the same seed repeats the same output. GPU and CPU runs of the same condition differ (earlier tools: 49 on GPU, 55 on CPU), so only rows from the same run are compared.

## First run (2026-12-06, CPU)


| | Model only | Raw data | First tools | Current tools |
|---|---:|---:|---:|---:|
| **All questions** | 27 / 100 | 23 / 100 | 31 / 100 | **55 / 100** |
| Reachability | 13 / 48 | 6 / 48 | 7 / 48 | **23 / 48** |
| · reachable trips | 1 / 24 | 0 / 24 | 4 / 24 | **17 / 24** |
| · unreachable trips | **12 / 24** | 6 / 24 | 3 / 24 | 6 / 24 |
| · one elevator closed | 11 / 32 | 4 / 32 | 6 / 32 | **18 / 32** |
| · two elevators closed | 2 / 16 | 2 / 16 | 1 / 16 | **5 / 16** |
| Travel time: reachable trips answered "yes" | 11 | 6 | 12 | 17 |
| · exact (±0 s) | 0 | 0 | 3 | **16** |
| · median error | 147 s | 150 s | 41 s | **0 s** |
| Critical elevator | 0 / 12 | 5 / 12 | **11 / 12** | **11 / 12** |
| Repair choice | 9 / 20 | 8 / 20 | 7 / 20 | **12 / 20** |
| Essential elevators | 5 / 20 | 4 / 20 | 6 / 20 | **9 / 20** |
| No final answer line | 20 | 23 | 21 | **6** |
| Unsupported claims | 12 | 10 | 15 | 22 |
| Tool calls (errors) | — | — | 595 (351) | 285 (91) |

"Unsupported claims" counts a route claimed for an unreachable trip, or an elevator number that does not exist at the station.

What the numbers show:

- **The current tools help most where an exact answer depends on the graph.** For reachable trips the model gave the exact travel time in 16 of 17 answers, against none without tools. It named the critical elevator in 11 of 12 cases, against none without tools.
- **Putting the raw data in the prompt does not help this model.** With every pathway in front of it, it scored lower than with nothing (23 against 27) and named no exact travel time. Searching a few hundred directed edges in text is the work the graph tools do for it.
- **The first tools fail mostly at the interface.** Of their 351 errors, 154 were station names passed where an ID was required and 101 were rejected arguments. The current tools had 91 errors in 285 calls.
- **The current tools are worse at saying "no".** With them the model claimed a route for 17 of 24 unreachable trips, against 10 of 24 without tools. In 13 of those 17 the time it gave equals the trip time with every elevator open. `plan_step_free_transfer` correctly returns `fastest: null`, but it also returns `restoration`, the route if the closed elevators reopened, with its seconds, and the model reported those seconds as the answer. This weakness was found in this run; the second run above changes the output and retests it.
- Repair choice and essential elevators stay low in every condition. The tools answer them only indirectly: the model has to compare plans across closures, and it rarely does.

## How the runs were made

- The four conditions ran one after another on 2026-12-06 (UTC+8): model only 09:25–09:34, current tools 09:34–11:10, raw data 11:10–13:07, first tools 13:07–15:07.
- **Times are not comparable between conditions.** Builds, browser tests and screenshot runs for the app shared the same CPU during the runs, so the seconds per question (median 4.5 s model only, 30 s current tools, 59 s raw data, 59 s first tools) mix model time with that load. They are recorded in the result files but are not reported as tool speed.
- Ollama runner restarts were retried, not scored (`ollamaRetries`: 0, 35, 24 and 17 in the order above). Requests that still failed after retries were scored as wrong: 3 with the current tools, 1 with raw data.
- Code under test: `scripts/mcp.mjs` gained a fifth tool, `rank_network_lifts`, 14 seconds before the current-tools run started. The harness offers only the four tools listed above, so the model never saw it. Later the same day, before the first-tools run, `src/routing.js` gained a recovery option for a rider stranded inside a station and two display helpers that the MCP server does not call. The first-tools server imports the current `src` modules, so it ran with those changes. They do not touch the fastest route, the closure handling or the restoration set that the scored answers depend on.
- The question set, scoring and prompts did not change after the first condition started.

## Limits

One small local model, one seed, 100 questions. The current tools were designed after reading failures on the first evaluation's development set; these questions are new, but the tools' authors chose the question types. The model-only condition shows what an agent would say without the graph, not what a model ought to know. Times are modeled from GTFS pathways at 0.9 m/s, not measured.

## Files and reproduction

First run: raw replies, every tool call with its arguments, and per-question scores: [model only](agent-benchmark/modelOnly.json), [raw data](agent-benchmark/rawData.json), [first tools](agent-benchmark/toolsV1.json), [current tools](agent-benchmark/toolsV2.json). Summary: [agent-benchmark.json](agent-benchmark.json).

Second run: one file per condition and set in [agent-benchmark/](agent-benchmark/), named `<condition>-gpu.json` and `<condition>-holdout-gpu.json`, with full replies and the text of every tool result. Summaries: [agent-benchmark-gpu.json](agent-benchmark-gpu.json), [agent-benchmark-holdout-gpu.json](agent-benchmark-holdout-gpu.json).

```sh
ollama pull qwen2.5:7b
node scripts/agent-benchmark.mjs --questions        # questions and answer key, no model
node scripts/agent-benchmark.mjs --arm=modelOnly    # also rawData, toolsV1, toolsV2; each run resumes from its file
node scripts/agent-benchmark.mjs --summary
# second run: GPU, seven conditions, original and holdout sets
SWITCHSTEP_GPU=1 node scripts/agent-benchmark.mjs --arm=toolsV3            # also toolsRepair, toolsSchema, toolsV2, modelOnly, rawData, toolsV1
SWITCHSTEP_GPU=1 node scripts/agent-benchmark.mjs --arm=toolsV3 --holdout
SWITCHSTEP_GPU=1 node scripts/agent-benchmark.mjs --summary [--holdout]
node scripts/agent-benchmark.mjs --tools-check [--holdout]                  # tools against the oracle, no model
```

`toolsV1` and `toolsV2` write `git show 334ee0d:scripts/mcp.mjs` and `git show e830ddd:scripts/mcp.mjs` to `scripts/.mcp-<commit>.mjs` and connect to them. Set `SWITCHSTEP_GPU=1` to let Ollama use the GPU.
