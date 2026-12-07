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

## Larger model (2026-12-07, GPU): qwen2.5:14b

The current tools were run again with `qwen2.5:14b` in place of `qwen2.5:7b`: same questions, prompts, seed, temperature and scoring. A larger model is expected to do better. All three sizes, including Qwen3.6-35B-A3B, are compared on one tool version in [Three model sizes on the same tools](#three-model-sizes-on-the-same-tools-2026-12-08-gpu).

| Original 100, current tools | qwen2.5:7b | **qwen2.5:14b** |
|---|---:|---:|
| **All questions** | 76 | **93** |
| Blocked trips answered "no" (of 24) | 20 | **23** |
| · claimed a route anyway | 2 | 1 |
| Reachable trips, right time (of 24) | 17 | **22** |
| Critical elevator (of 12) | 6 | **12** |
| Repair choice (of 20) | 17 | 18 |
| Essential elevators (of 20) | 16 | 18 |
| No final answer line | 14 | 4 |
| Unsupported claims | 3 | 2 |
| Tool calls (errors) | 286 (131) | 1,251 (573) |
| Median seconds per question | 1.6 | 9.4 |

| Original 100, model only (no tools) | qwen2.5:7b | qwen2.5:14b |
|---|---:|---:|
| **All questions** | 28 | 25 |
| Blocked trips answered "no" (of 24) | 11 | 9 |
| · claimed a route anyway | 9 | 15 |
| Reachable trips, right time (of 24) | 1 | 5 |
| Critical elevator (of 12) | 0 | 0 |
| Essential elevators (of 20) | 6 | 0 |
| No final answer line | 20 | 32 |

| Holdout 64, current tools | qwen2.5:7b | **qwen2.5:14b** |
|---|---:|---:|
| **All questions** | 43 | **49** |
| Blocked trips answered "no" (of 22) | 15 | **20** |
| · claimed a route anyway | 6 | **2** |
| Reachable trips, right time (of 14) | 8 | 10 |
| Which closed lifts restore (of 16) | 13 | 12 |
| Essential elevators, leaving (of 12) | 7 | 7 |
| No final answer line | 5 | 3 |
| Tool calls (errors) | 149 (66) | 928 (486) |

What the numbers show:

- **The larger model gets 93 of 100 and 49 of 64 held out.** On the original set it answers 21 questions the 7B model missed and misses 4 the 7B model answered; 72 are right in both. On the holdout, false "yes" answers fall from 6 to 2 of 22 blocked trips. Essential elevators when leaving stay at 7 of 12 for both sizes.
- **Size alone does not help; the graph does.** Without tools the 14B model scores 25 of 100, below the 7B model's 28, and claims a route for 15 of 24 blocked trips. With the tools it scores 93.
- **The critical-elevator drop was the small model's.** With the same tools, 14B names the critical elevator in 12 of 12, where 7B had 6 of 12.
- **The misses are in how the model used the tools.** The tools match the oracle on every question (`--tools-check`). Two misses repeat the 7B pattern of asking about a different trip: in #22 and #61 the model first got the right result for the named platform, then asked again for any exit (`@exit`) and reported that time. #6 received "no single lift outage blocks this trip" and answered with the trip time. #56 and #71 ended with a question back to the user after an ID error, #90 gave a time without yes or no, and #98 answered "NO" to a which-lift question.
- **It works harder for it.** It made 1,251 tool calls against 286, with a similar share of errors (mostly a station name or wrong ID, which the error message then corrected), and took a median 9.4 s per question against 1.6 s.

How this run was made: original set 2026-12-07 20:22–20:53 (UTC+8), Ollama with flash attention and an 8-bit KV cache (`OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`) so the 14B model and its 16,384-token context fit in the GPU's 12 GB. The holdout ran 20:53–21:16. Model only ran 21:16–21:18. Requests were retried when the Ollama runner stopped answering (2 on the original set, 9 on the holdout, where the runner was restarted twice); every question got a reply from the model. The result files carry the model name (`*-qwen2514b.json`), and `SWITCHSTEP_MODEL=qwen2.5:14b` selects the model.

## Input reading (2026-12-07, GPU): qwen2.5:14b

With the current tools the 14B model made 1,251 tool calls on the original set, and 573 failed. Most failures were a station passed as a made-up ID (`place-wlnd` for Wonderland, `place-hmkt` for Haymarket) or a place passed by a loose name ("Haymarket & North"); the model then retried until an ID worked. **toolsV4** (commit `04d3a24`) reads such input when only one reading fits, and reports every reading in `inputReadAs`, so the agent and the user see what was assumed:

- A station that is not an exact ID or name is read from a unique ID or name prefix, or from a near spelling that holds every place the trip names. Without a trip, a near spelling is not guessed.
- A place is read from its ID, its exact name, the tokens of its ID, or the words left after the station's own name, of the kind the input asks for (platform or track; entrance, door or exit).
- When nothing fits, the error lists the closest station IDs, or every place at the station.

The routing and answers are unchanged: the tools still match the oracle on every question of every set (`--tools-check`).

The readings were written from the failed calls in the original and holdout logs, so those two sets are not a clean test of them. A **fresh set** was drawn after the change (`--fresh=20261208`: 60 questions at 34 stations with the holdout's structures and wording, another seed; one question is also in the holdout) and run with both versions.

| qwen2.5:14b | Original 100, V3 | V4 | Holdout 64, V3 | V4 | Fresh 60, V3 | **V4** |
|---|---:|---:|---:|---:|---:|---:|
| **All questions** | 93 | 91 | 49 | 55 | 51 | **53** |
| Blocked trips answered "no" | 23/24 | 23/24 | 20/22 | 19/22 | 19/23 | 21/23 |
| Reachable trips, right time | 22/24 | 24/24 | 10/14 | 11/14 | 8/9 | 7/9 |
| Critical elevator | 12/12 | 8/12 | | | | |
| Repair choice | 18/20 | 17/20 | | | | |
| Which closed lifts restore | | | 12/16 | 16/16 | 12/16 | 14/16 |
| Essential elevators | 18/20 | 19/20 | 7/12 | 9/12 | 12/12 | 11/12 |
| No final answer line | 4 | 5 | 3 | 1 | 2 | 1 |
| Tool calls | 1,251 | 532 | 928 | 397 | 662 | **284** |
| · errors | 573 | 180 | 486 | 166 | 337 | **81** |
| Median seconds per question | 9.4 | 3.1 | 6.7 | 3.4 | 9.8 | **3.3** |

What the numbers show:

- **The same answers for far less work.** On every set the model made less than half the tool calls, a quarter to a third of the errors, and answered in a third to a half of the time. On the fresh set it scored 53 against 51; the two versions agree on 47 questions, V4 alone answers 6 and V3 alone 4.
- **Negative result: critical elevator fell from 12 to 8 of 12 on the original set.** In all four misses `rank_critical_lifts` returned the right elevator first. The model then kept calling other tools at Savin Hill (#57, 23 calls) and Haymarket (#82, 27 calls, the last ranking with every lift closed) and answered another elevator, and at Wonderland (#55) and North Station (#74) it copied the answer template instead of answering. The fresh sets have no critical-elevator questions, so this is measured only here.
- **A reading can be wrong.** Three of V4's seven fresh-set misses (#36, #50, #54) are at Assembly: the model passed `place-asmn`, a prefix of Ashmont's ID, and V4 read it as Ashmont, although the doorway, platform and closed lifts in the same call were Assembly's. The prefix rule returned before the trip was checked. The reading was reported (`inputReadAs`), but the model did not act on it.
- **Asking for any exit instead of the named one** (#17, #35) remains, as with the 7B model: the tool answered `@exit` correctly and the model reported that exit's time for the doorway the question named.

### toolsV5: a guess must hold the whole trip

**toolsV5** (commit `ba1505a`) changes two things found on the fresh set. A guessed station (a prefix or near spelling, never an exact ID or name) must hold every place the trip names and every closed lift, so `place-asmn` with Revolution Dr, Oak Grove and #717–#719 is read as Assembly. And a reachable `@exit` answer names the exit it chose ("170 seconds to the nearest exit, Mattapan Line (Lobby). For a particular exit, pass its name as to."). Both are checked by `npm run verify:mcp`. Since the change was made from the first fresh set's failures, V5 and V4 were compared on a **second fresh set** (`--fresh=20261209`: 62 questions; one is also in the first fresh set, none in the original or the holdout).

| Second fresh set, 62 questions at 44 stations | V4 | V5 |
|---|---:|---:|
| **All questions** | **49** | 48 |
| Blocked trips answered "no" (of 23) | 22 | 22 |
| Reachable trips, right time (of 11) | 7 | 6 |
| Which closed lifts restore (of 16) | 11 | 12 |
| Essential elevators, leaving (of 12) | 9 | 8 |
| No final answer line | 1 | 2 |
| Tool calls (errors) | 425 (134) | 392 (127) |
| Median seconds per question | 4.2 | 3.9 |

**No measurable gain.** The two versions agree on 47 of 62 questions. V5 alone answers #13, an Assembly question where the model again passed `place-asmn`: V4 read it as Ashmont, V5 as Assembly. V4 alone answers #5 and #8. In #5 the model saw V5 name the nearest exit, asked again for the named exit and got the right 182 seconds, then wrote `ANSWER: 182` without YES; in #8 it made 40 calls across six tools and answered with a travel time. In #49 the model passed `place-alew` for Andrew: V4 read it as Alewife, and V5 refused it because #879 and #880 are not at Alewife, but the model still did not reach Andrew. Both changes stay because they stop a wrong station from being answered, not because they raise the score.

How these runs were made: 2026-12-07 (UTC+8), qwen2.5:14b on the GPU with the settings of the larger-model run, one condition after another, finishing at 22:21 (V4 original), 22:31 (V4 holdout), 22:42 and 22:56 (first fresh set, V4 then V3), 23:07 and 23:17 (second fresh set, V5 then V4). Each version runs the server of its own commit. Ollama runner stops were retried, not scored (5 in V4's first fresh run, 1 in each second-fresh run); every question got a reply from the model.

## Three model sizes on the same tools (2026-12-08, GPU)

The latest tools (toolsV5) were run with three local models: `qwen2.5:7b`, `qwen2.5:14b` and `qwen3.6:35b-a3b` (a 35B mixture-of-experts model with 3B active parameters, run without its thinking mode). Same questions, prompts, seed, temperature, reply budget and scoring as every run above.

| Original 100, toolsV5 | qwen2.5:7b | qwen2.5:14b | **qwen3.6:35b-a3b** |
|---|---:|---:|---:|
| **All questions** | 86 | 93 | **100** |
| Blocked trips answered "no" (of 24) | 23 | 23 | **24** |
| · claimed a route anyway | 0 | 1 | 0 |
| Reachable trips, right time (of 24) | 22 | 24 | **24** |
| Critical elevator (of 12) | 4 | 9 | **12** |
| Repair choice (of 20) | 19 | 18 | **20** |
| Essential elevators (of 20) | 18 | 19 | **20** |
| No final answer line | 13 | 5 | 0 |
| Unsupported claims | 1 | 1 | 0 |
| Tool calls (errors) | 177 (61) | 562 (224) | 200 (2) |
| Median seconds per question | 1.0 | 3.1 | 4.9 |
| **Model only, no tools** | 28 | 25 | 24 |

| Holdout 64, toolsV5 | qwen2.5:7b | qwen2.5:14b | **qwen3.6:35b-a3b** |
|---|---:|---:|---:|
| **All questions** | 45 | 54 | **62** |
| Blocked trips answered "no" (of 22) | 15 | 20 | **22** |
| Reachable trips, right time (of 14) | 6 | 10 | **14** |
| Leaving a station (of 23) | 10 | 19 | **23** |
| Which closed lifts restore (of 16) | 16 | 16 | 15 |
| Essential elevators, leaving (of 12) | 8 | 8 | 11 |
| Tool calls (errors) | 98 (33) | 433 (147) | 145 (0) |

What the numbers show:

- **With the graph, the largest model answers all 100 original questions and 62 of 64 held out.** It never claims a route for a blocked trip, gives every reachable trip its exact time, and names the critical elevator in 12 of 12.
- **Without the graph, the larger models do no better.** The three sizes score 28, 25 and 24 of 100 on their own; Qwen3.6 claims a route for 6 of 24 blocked trips and gives none of the 24 reachable trips the right time. The answers come from the graph, not from what the model knows.
- **The larger model uses the tools better, not more.** Qwen3.6 makes about two calls per question with almost no errors (2 in 200, none in 145 held out); the 14B model makes 562 calls with 224 errors for 93.
- **The two holdout misses are the model's reading of the question.** In #9 it took "South Station", the platform's name, as the station and searched South Station instead of Courthouse. In #20 it searched "Somerville Ave" without "(Elevator)" and used the other Somerville Ave elevator doorway; the tool answered that trip correctly.
- **The critical-elevator weakness is a small-model one.** The 7B model names it in 4 of 12 and the 14B in 9 of 12 with these tools; Qwen3.6 in 12 of 12.

How these runs were made: 2026-12-07 23:40 to 2026-12-08 00:50 (UTC+8), one after another on the RTX 4070 SUPER: Qwen3.6 with tools, model only and holdout, then 14B and 7B with tools on both sets. Qwen3.6-35B-A3B (Q4_K_M, 22 GB) does not fit in 12 GB, so 20 of its 41 layers ran on the GPU and the rest on the CPU (`SWITCHSTEP_NUM_GPU=20`). A first attempt with 18 layers left too little system memory and the Ollama runner stopped answering; it was discarded at question 14 and the run restarted from the beginning with 20 layers. Runner restarts were retried, not scored (3 in each Qwen3.6 run with tools, 0 to 3 in the others); every question got a reply from the model.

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

Three local models (7B and 14B for every later tool version, 35B-A3B for toolsV5 only), one seed, 100 questions plus 64 held out and two fresh sets of 60 and 62. Each fresh set was run once per version; differences of one or two questions between versions are within what a different wording or seed could change. The current tools were designed after reading failures on the first evaluation's development set; these questions are new, but the tools' authors chose the question types. The model-only condition shows what an agent would say without the graph, not what a model ought to know. Times are modeled from GTFS pathways at 0.9 m/s, not measured.

## Files and reproduction

First run: raw replies, every tool call with its arguments, and per-question scores: [model only](agent-benchmark/modelOnly.json), [raw data](agent-benchmark/rawData.json), [first tools](agent-benchmark/toolsV1.json), [current tools](agent-benchmark/toolsV2.json). Summary: [agent-benchmark.json](agent-benchmark.json).

Second run: one file per condition and set in [agent-benchmark/](agent-benchmark/), named `<condition>-gpu.json` and `<condition>-holdout-gpu.json`, with full replies and the text of every tool result. Summaries: [agent-benchmark-gpu.json](agent-benchmark-gpu.json), [agent-benchmark-holdout-gpu.json](agent-benchmark-holdout-gpu.json).

Larger model: the same files with `-qwen2514b` added, such as [toolsV3-gpu-qwen2514b.json](agent-benchmark/toolsV3-gpu-qwen2514b.json). Input reading: `toolsV4-*` and `toolsV5-*`, and the fresh sets `*-fresh20261208-*` and `*-fresh20261209-*`, with summaries [agent-benchmark-fresh20261208-gpu-qwen2514b.json](agent-benchmark-fresh20261208-gpu-qwen2514b.json) and [agent-benchmark-fresh20261209-gpu-qwen2514b.json](agent-benchmark-fresh20261209-gpu-qwen2514b.json). Three sizes: `toolsV5-gpu.json` (7B), `toolsV5-gpu-qwen2514b.json`, [toolsV5-gpu-qwen3635ba3b.json](agent-benchmark/toolsV5-gpu-qwen3635ba3b.json), the `-holdout-` files, and [modelOnly-gpu-qwen3635ba3b.json](agent-benchmark/modelOnly-gpu-qwen3635ba3b.json); summary [agent-benchmark-gpu-qwen3635ba3b.json](agent-benchmark-gpu-qwen3635ba3b.json).

```sh
ollama pull qwen2.5:7b
node scripts/agent-benchmark.mjs --questions        # questions and answer key, no model
node scripts/agent-benchmark.mjs --arm=modelOnly    # also rawData, toolsV1, toolsV2; each run resumes from its file
node scripts/agent-benchmark.mjs --summary
# second run: GPU, seven conditions, original and holdout sets
SWITCHSTEP_GPU=1 node scripts/agent-benchmark.mjs --arm=toolsV3            # also toolsRepair, toolsSchema, toolsV2, modelOnly, rawData, toolsV1
SWITCHSTEP_GPU=1 node scripts/agent-benchmark.mjs --arm=toolsV3 --holdout
SWITCHSTEP_GPU=1 node scripts/agent-benchmark.mjs --summary [--holdout]
# larger model: same commands with SWITCHSTEP_MODEL (flash attention and q8_0 KV cache set on ollama serve)
SWITCHSTEP_GPU=1 SWITCHSTEP_MODEL=qwen2.5:14b node scripts/agent-benchmark.mjs --arm=toolsV3 [--holdout]
SWITCHSTEP_GPU=1 SWITCHSTEP_MODEL=qwen2.5:14b node scripts/agent-benchmark.mjs --arm=toolsV4 --fresh=20261208   # also toolsV3; toolsV5 and toolsV4 with --fresh=20261209
# three sizes on toolsV5; Qwen3.6 is larger than 12 GB, so only 20 layers go to the GPU
SWITCHSTEP_GPU=1 SWITCHSTEP_MODEL=qwen3.6:35b-a3b SWITCHSTEP_NUM_GPU=20 node scripts/agent-benchmark.mjs --arm=toolsV5 [--holdout]   # also modelOnly
node scripts/agent-benchmark.mjs --tools-check [--holdout]                  # tools against the oracle, no model
```

Every tools condition runs the server of the commit it was published with (`toolsV1` 334ee0d, `toolsV2` e830ddd, `toolsSchema`, `toolsRepair` and `toolsV3` 85348c0, `toolsV4` 04d3a24, `toolsV5` ba1505a): the harness writes `git show <commit>:scripts/mcp.mjs` to `scripts/.mcp-<commit>.mjs` and connects to it. Set `SWITCHSTEP_GPU=1` to let Ollama use the GPU.
