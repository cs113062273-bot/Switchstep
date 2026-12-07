# Time-dependent lift availability and scheduled recovery

Checking lift availability again during an archived disruption reached an exit in **17 of 30** initially stranded platform cases, compared with **11 of 30** using the departure snapshot. All six additional arrivals were also reachable by waiting for a local lift to reopen. For the 11 cases already served by the departure-snapshot policy, rechecking saved zero time.

| Policy | Reached an exit within 90 minutes | Median among arrivals |
|---|---:|---:|
| Departure snapshot with up to two rides | 11 / 30 | 19m 03s |
| Recheck with station pathways and up to two rides | 17 / 30 | 27m 24s |
| Recheck with station pathways alone | 8 / 30 | 72m 00s |
| Earliest-arrival bound with the full retrospective windows | 17 / 30 | 27m 24s |

The six additional cases span three notices at Community College, Broadway, and Back Bay. Their modeled arrival times range from 53m 21s to 88m 13s. The joint search can offer the scheduled detour where waiting alone is insufficient, and the observed gains over the departure-snapshot baseline in this sample come from waiting for restored access. The medians describe different sets of arrivals.

## Reproduce

Run `npm ci` and `npm run bench:temporal` from the repository root. The benchmark opens [the Relate store](../store/mbta.rl), reads the [bundled MBTA snapshot](../public/data/mbta.json) and [archived notices](../public/data/mbta-alerts.json), and writes [case-level results](temporal-benchmark.json). The same 30 platform/window pairs come from the [53-window recovery benchmark](recovery.md). Each had a mapped street exit in the nominal graph and none with the closures active at the recorded start. The script asserts that the departure-snapshot planner reproduces each published baseline duration.

The timetable uses the dated Relate service graph in all policies. The journey starts at the recorded window start and ends at a mapped entrance of the original station. The search uses the same 90-minute absolute deadline, 0.9 m/s pace, and 30-second connection margin. The execution check evaluates lift availability at the start of each elevator traversal. Replanning starts at the reached point and keeps the trips already taken within the two-ride limit.

**Information available to the planner.** The departure-snapshot policy sees the closures active at departure and keeps that set for its single plan. The recheck policy receives only the closure set at each simulated observation. It replans from the current position if a planned lift is found closed, and checks again every 60 seconds when it has no route. For the hindsight bound alone, the search can wait directly to the end of an archived closure before boarding a lift edge.

**Interpretation.** The [MBTA LAMP archive](https://performancedata.mbta.com/lamp/) supplies final advisory windows, and the bundled extraction lacks a versioned history of when each change became public. Recheck therefore assumes an observation can see the effective archived state at that moment. It receives neither future notices nor future reopening times. The estimate uses scheduled trains and modeled walking, with no rider outcome observations or real-time delay feed.

## In the product

For a recorded notice with no route inside the station, **Recovery** in the browser and `recover_step_free_journey` over MCP add a **Wait and replan** option next to the scheduled turnback whenever it differs from that turnback. It is computed by `recheckJourney` in [`src/timetable.js`](../src/timetable.js) with the policy above. The pathways, lift keys, dated departures and notice windows come from Relate Cypher, and **Evidence** lists those calls under "Wait and replan with lift status checked each minute". Lifts in the notice follow their recorded windows. A simulated closure, or a lift found closed on arrival, has no recorded end and stays closed for the whole replay. The option shows the waits, the lift that reopened and each walking and riding step with its clock time.

`npm run bench:temporal` runs the shipped `recoveryAnalysis` through the native Relate store for all 30 cases, with the same inputs the browser sends. It checks the result against the reference replay in this script, which reads walks and notices from the raw JSON. All 30 agree: 11 scheduled turnbacks, 17 arrivals with rechecking and 6 new **Wait and replan** options. Every returned itinerary is continuous in time and place and never enters a lift while that lift is closed. A full analysis with the replay takes a median of 0.73 s natively. Both paths share `planTimetable`, so this checks the Relate data path and the replay loop, not the timetable search itself. The **Wait for a reopened lift** example opens the Community College case.
