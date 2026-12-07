# Agent evaluation

Does an agent answer step-free questions more accurately with Switchstep's MCP tools than without them? `npm run eval:agent` asks a local open-weight model the same questions under two conditions and scores each answer against the routing engine.

## Setup

| | |
|---|---|
| Model | `qwen2.5:7b` through [Ollama](https://ollama.com) 0.40.21, temperature 0, seed 7, 16,384-token context, at most 1,024 tokens per reply |
| Hardware | RTX 4070 SUPER 12 GB, shared with another local inference job during the runs |
| Model only | System prompt and question, no tools |
| With graph tools | The same prompt plus `find_waypoint`, `inspect_station`, `plan_step_free_transfer` and `rank_critical_lifts` from [`scripts/mcp.mjs`](../scripts/mcp.mjs) over a real MCP stdio connection, up to 10 tool rounds |
| Scoring | The last `ANSWER:` line. Reachability needs the right yes/no and, if yes, the time within max(30 s, 15%) of the engine's fastest route. Lift questions need the exact elevator number. |

Questions are drawn at random from MBTA stations with at least two mapped elevators, and the answers come from `routing.js` on the Relate graph, which [verification](verification.md) checks against an independent oracle. Three types:

- **Reachability**: with one elevator out, can a wheelchair user get from a named entrance to a named platform, and how long does it take? Half of the cases are reachable and use the closed elevator's station; half are not.
- **Critical lift**: which elevator's closure cuts the most entrance/platform connections? Only stations with a single top elevator are used.
- **Repair choice**: with two elevators out and a trip blocked, which one of the two restores it?

## Results

The development set (seed 20261207, 30 questions at 17 stations) exposed problems in the original tools. After the tools were changed, a held-out set (seed 20261208, 27 questions at 22 stations not in the development set) was generated and run once.

| Questions | Model only | Original tools | Current tools |
|---|---:|---:|---:|
| Development, all | 9 / 30 | 20 / 30 | **28 / 30** |
| Held-out, all | 11 / 27 | 16 / 27 | **25 / 27** |
| Held-out reachability: reachable cases | 0 / 6 | 1 / 6 | 5 / 6 |
| Held-out reachability: unreachable cases | 5 / 6 | 2 / 6 | 6 / 6 |
| Held-out critical lift | 0 / 6 | 5 / 6 | 6 / 6 |
| Held-out repair choice | 6 / 9 | 8 / 9 | 8 / 9 |
| Held-out tool calls (errors) | — | 156 (59) | 41 (8) |
| Held-out median seconds per question | 0.6 | 5.6 | 3.1 |

Without tools, the model gave a correct travel time for 1 of the 12 reachable trips across both sets. Most of its correct reachability answers are "no", which it gives to most outage questions. It never named the most critical elevator.

The two held-out misses with current tools: at Orient Heights the model returned an empty reply without calling a tool, and at Arlington it called the critical-lift ranking instead of route planning, then guessed between the two elevators.

Raw answers, tool calls and arguments: [development](agent-eval.json), [development with original tools](agent-eval-original-tools.json), [held-out](agent-eval-holdout.json), [held-out with original tools](agent-eval-holdout-original-tools.json).

## What changed in the tools

The first development run showed that the model passed station names where IDs were expected, invented IDs such as `place-hay`, and picked a same-named platform at another station (MBTA platforms are named for their direction, so "Copley & West" exists at many stations). The original tools rejected these calls with messages that did not say what to send instead, and the model repeated them until it ran out of rounds. The MCP server now:

- resolves exact station names and unambiguous ID or name prefixes, and accepts place names within the chosen station;
- returns the valid station, place or lift IDs in every rejection;
- lets `find_waypoint` search within one station;
- describes every parameter, including that `pace` should normally be omitted;
- explains in `plan_step_free_transfer` that a null `fastest` means no step-free route, and that `restoration` names the lifts to reopen.

The routing, Cypher and graph are unchanged. Before the reported runs the harness was also changed for every condition: questions name the entrance and the platform, the system prompt notes that platform names describe direction, and Ollama runner restarts are retried rather than scored as wrong answers (the field `ollamaRetries` records them: 0 in every run except the held-out original-tools run, which needed 7; no request failed). At temperature 0 the model-only answers were identical in both held-out runs.

## Limits

One small model, one seed and fewer than 60 questions. The tool changes were designed after reading failures on the development set, which is why the held-out set exists; its questions use the same three templates. The model-only condition is not a test of what a model should know, because nobody memorizes pathway timings. It shows what an agent would say without the graph. Times are modeled from GTFS pathways at 0.9 m/s, not measured.

## Reproduce

```sh
ollama pull qwen2.5:7b
npm run eval:agent                 # development set
node scripts/agent-eval.mjs --holdout
node scripts/agent-eval.mjs --questions   # print questions and answers without a model
```

To run the original tools, save `git show 334ee0d:scripts/mcp.mjs` as `scripts/.mcp-original.mjs` and set `SWITCHSTEP_MCP` to its path and `SWITCHSTEP_EVAL_OUT` to a new output file.
