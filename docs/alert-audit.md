# Elevator alert audit

MBTA elevator alerts carry two kinds of information: a sentence for people ("JFK/UMass Elevator 831 (Ashmont branch platform to lobby) is unavailable") and a list of stops for software (`informed_entity.stop_id`). Trip planners, apps and screens show an alert to riders of the stops on that list. This audit sets every recorded elevator alert against MBTA's own GTFS pathways in the Relate graph and asks one question: **does the alert's stop list include every platform the closure leaves with no step-free way in or out?**

## Result

From 2019-02-01 to 2026-12-07 the MBTA published 13,742 alert/elevator pairs with the effect `ELEVATOR_CLOSURE`. 12,933 are about an elevator in the current pathway graph; for 4,984 of them, closing that elevator on its own leaves at least one platform with no step-free entrance or exit. 4,878 of those name only stops that exist in the current layout and are judged here (106 use older stop IDs and are left out).

| | Alerts |
|---|---:|
| Judged (the closure strands a platform; all named stops in the current layout) | 4,878 |
| **Leave out a platform the closure strands** | **289** |
| · and name another platform instead, one that keeps a step-free route | 175 |
| · and name no platform at all | 59 |

Every one of the 289 is at one of seven elevators. The same omission recurs for years:

| Elevator | Alerts | First | Last | Left out | Named instead |
|---|---:|---|---|---|---|
| JFK/UMass #831 (Ashmont branch platform to lobby) | 66 | 2019-10-01 | 2026-12-06 | Ashmont, Alewife (from Ashmont) | Braintree, Alewife (from Braintree) |
| Charles/MGH #951 | 59 | 2019-11-09 | 2026-10-07 | Ashmont/Braintree | — |
| Wood Island #889 (Bowdoin platform to pedestrian bridge) | 55 | 2019-11-09 | 2026-12-02 | Wonderland | Bowdoin |
| Shawmut #954 (Ashmont platform to lobby) | 34 | 2021-06-05 | 2026-10-25 | Ashmont | Alewife |
| Forest Hills #841 | 34 | 2023-07-12 | 2026-02-19 | Commuter Rail (shared platform stop) | the track stops only |
| Porter #986 | 21 | 2024-04-24 | 2025-08-16 | Commuter Rail (shared platform stop) | the track stops only |
| Shawmut #953 (Alewife platform to lobby) | 20 | 2019-12-16 | 2026-02-01 | Alewife | Ashmont |

At Forest Hills and Porter the alerts list the individual commuter rail tracks but not the shared platform stop the pathways also strand, a smaller gap. The other **234** alerts leave out a rapid transit platform entirely. Charles/MGH #951 names only the doorway, never the Ashmont/Braintree platform. The JFK/UMass and Shawmut alerts contradict their own text: the header names the Ashmont-branch (or Alewife) platform, the stop list names the platforms across the tracks. At Wood Island the stop list matches the header (Bowdoin), but MBTA's pathways also route the only step-free link between the pedestrian bridge and the street through #889, so the Wonderland platform is cut off too and is not listed; the Bowdoin platform keeps a level route through the fare gates.

The omissions are not falling: 7 in 2019, 15 in 2020, 35, 31, 47, 48, 54 and 52 in 2021–2026, against 149 to 853 judged alerts a year ([alert-audit.json](alert-audit.json), `byYear`).

**Live.** The same check runs on the alerts in effect whenever Switchstep is opened (**Elevators out now**). On 2026-12-07 alert 1049172 for JFK/UMass #831 listed the Braintree platforms while the closure left the Ashmont platforms with no step-free way in or out, and a rider's saved trip from Columbia Rd to the Ashmont platform was reported as having no step-free route.

## Method

1. `scripts/extract-alert-stops.py` reads MBTA's LAMP GTFS-Realtime alert archive ([LAMP_RT_ALERTS.parquet](https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet), downloaded 2026-12-07) and groups the rows of every `ELEVATOR_CLOSURE` alert by alert and elevator, keeping the stop IDs of its informed entities.
2. `scripts/alert-audit.mjs` opens the Relate store built from the MBTA GTFS of 2026-11-20 (`store/mbta.rl`). For every mapped elevator, the network ranking (`networkImpact`, the same code as **Impact → Network**) closes that elevator alone and lists the platforms that lose every step-free entrance or every step-free exit.
3. An alert is counted when a platform on that list is missing from its stops. `place-` parent stations are ignored; a platform the alert names that keeps a step-free route is reported as named instead.

The graph is the arbiter only in the sense that it is MBTA's own published pathway data: "strands" means no step-free route in the GTFS pathways while that elevator is closed. A platform with an unmapped step-free route (a ramp missing from GTFS, for example) would appear stranded here. The judgement uses the current layout for all years; alerts whose stops are not in that layout are excluded rather than guessed.

## Reproduce

```sh
curl -O https://performancedata.mbta.com/lamp/tableau/alerts/LAMP_RT_ALERTS.parquet
python scripts/extract-alert-stops.py LAMP_RT_ALERTS.parquet alert-stops.json   # needs polars
node scripts/alert-audit.mjs alert-stops.json                                     # writes docs/alert-audit.json
```

The archive is updated continuously, so later runs include later alerts.
