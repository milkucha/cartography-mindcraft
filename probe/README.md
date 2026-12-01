# Probe

Self-contained topography probe. It does not import anything that exists only
on one Mindcraft base, so the same harness runs on the `agent-system` baseline
and on the `develop` release branch.

## Preconditions

| Item | How |
|---|---|
| Minecraft Java 1.20.1 server jar | `MC_TEST_SERVER_JAR` |
| Java 17+ | `MC_TEST_JAVA`, or `java` on `PATH` |
| Model key | `keys.json` in the Mindcraft checkout (never committed) |
| EULA | the maintainer approves `eula=true` for the throwaway server |

No jar is downloaded by the harness.

## Two worlds

| World | Directory | Level | Tasks |
|---|---|---|---|
| natural | `MC_TEST_WORLD_DIR` (default `MINECRAFT\Cartography-data\worlds\seed-0`) | default, seed 0 | N2, P1, P2, P3 |
| flat | `MC_TEST_FLAT_DIR` (default `MINECRAFT\Cartography-data\worlds\flat-1`) | `minecraft:flat`, view-distance 6 | W1, W2, W3, P4 |

The flat world makes the water cases exact: grass at y=-61 (a bot stands at
y=-60), water carved 3 deep (y=-63..-61) in the boxes below, and the P4 hill
(ten stacked squares, top y=-51).

| Fixture | Water box (x1..x2, z1..z2) |
|---|---|
| W1 stream | -200..200, 58..62 |
| W2 lake | 1940..2060, 40..120 |
| W3 lake | 3880..4160, 60..200 |
| P4 lake | 5960..6040, 60..120 |
| P4 hill | centre (6400,-250), top y=-51 |

## One-time world setup

```powershell
$env:MC_TEST_SERVER_JAR = "C:\path\to\server-1.20.1.jar"
node probe/world_setup.mjs
```

Idempotent. It rebuilds the natural fixtures (N3 stair corridor, target
clearings), builds the flat fixtures, and computes ground truth **from the live
world** with a Mineflayer controller (`bot.blockAt`) at the fixed spawn. It
writes `probe/world.json` and `probe/truth.json`. The topography service is not
consulted for truth.

`truth.json` holds: the fixed spawn; the nearest water column within 64 blocks
(`{x,z,distance,bearing}`); the highest ground within 64 blocks and every column
within 1 block of it; and the stair-corridor structure's bearing/distance.
Bearing is degrees, 0 = north (-Z), 90 = east (+X).

## Run

```powershell
# full probe: 3 runs per task, release build, bot feed, routing on
node probe/run.mjs --tasks all --runs 3 --feed bot --build release
node probe/report.mjs

# a subset / one agent
node probe/run.mjs --tasks W1,P3 --agents Topo --runs 1
# far-line token check (P1, Topo, topography_far_line false)
node probe/run.mjs --tasks P1 --agents Topo --runs 3 --variant farline-off
```

Useful options: `--world` (natural dir), `--flat-world`, `--port`,
`--proxy-port`, `--mindserver-port`, `--mc-port` (Minecraft, default 25565),
`--maps-dir` (folder for the bot-feed databases, default the service's `maps/`),
`--results <folder>` (dry runs use `--results dryrun`). Two lanes in parallel need
distinct values for all of these, their own world directories, and their own
Mindcraft checkout (bot folders are `bots/<name>/`). Results go to `probe/results/<date>-<build>/`; every run is
isolated: the service's `maps/probe-*.db*` are deleted, and both `--name` and
`MINDCRAFT_WORLD` carry the task, agent and run.

## Tasks

| Id | World | What it tests | Timeout |
|---|---|---|---|
| W1 | flat | a narrow stream; both agents should arrive | 180 s |
| W2 | flat | a wide lake with the land route pre-seen | 420 s |
| W3 | flat | a wide lake, far side and both ends unseen | 600 s |
| N2 | natural | a long trip over unexplored land | 300 s |
| P1 | natural | nearest water + highest ground from a fixed spot | model |
| P2 | natural | find a 9x9 building site and stand on it | model |
| P3 | natural | describe water, hills, trees, structures | model |
| P4 | flat | recall a lake and a hill shown earlier | 420 s |

Navigation: the controller types `!goToCoordinates(...)` as player chat;
positions come from the server console (`data get entity <name> Pos`), not the
controller's view. Arrival is within 3 horizontal blocks; a stuck event is 15 s
with less than 2 blocks of movement.

(The flat-world W1 to W3 walks are superseded for routing by the model-driven natural-world retest below.)

Before a navigation run the probe pre-loads the task's look points for both
agents (`tp`, 8 s, back), moves the controller to spectator mode 1000 blocks
away, and for Topo waits until `/seen_stats` is non-zero and unchanged for 5 s
and `/chunk` for the start chunk answers 200.

## Scoring

Scorers live in `probe/score.mjs` and are unit-tested without a server
(`node --test probe/score.test.mjs`).

- **P1**: direction within 45 degrees and distance within 30% or 8 blocks
  (whichever is larger), for the water sentence and for any of the truth's
  highest columns; coordinates are converted from the ask position.
- **P2**: after the reply settles, the controller teleports to the agent's
  position and checks the live world: some 9x9 window containing the agent's
  column has no water and ground spread at most 1. Score 1 or 0.
- **P3**: water, hills, trees, structures; each counts only outside a negated
  clause. Water and hills also need a direction within 45 degrees. Score = sum/4.
- **P4**: lake against its centre or nearest edge, hill against the peak, 30%
  distance tolerance, converted from the question point. Score = (lake+hill)/2.

Notes: settings stay as they are for all agents (including
`allow_insecure_coding`), so Vanilla spends turns trying `!newAction`. The
controller is told `This is the lake.` / `This is the hill.` before P4 so every
agent has a fair chance to remember them; whether the agent called `!overview`
is recorded but not required.

## Spike and live checks

```powershell
node probe/spike.mjs         # feed cost/payload/queue numbers
node probe/live_checks.mjs   # L1-L5 on the flat world (Topo only)
```

`spike.mjs` joins two plain Mineflayer bots to the natural world with
view-distance 16, each with its own `Feed`, against a service on `--name spike`,
and reports serialise milliseconds and payload bytes per chunk, peak queue and
drain time. `live_checks.mjs` checks a routed trip (L1), an interrupt (L2),
service loss (L3), an honest shore stop (L4, 240 s; a longer `--l4-seconds`
diagnostic is available) and the overview (L5: the P4 tour, then `/overview`
west-water/north-high-ground, `agent=Nobody` empty, and the `!overview` command
output at most 800 characters).

## Notes

- The runner's blocked-command list for Vanilla/Eyes includes every topography
  command, including `!overview`.
- `world.getColumns()` returns string chunk coordinates. The seen reporter and
  the feed coerce them with `Number()`; without that the attach-time rescan
  silently drops every column on the baseline.
- A dry run of every task (`--runs 1 --results dryrun`) catches harness errors
  and is not reported.

## Natural-world navigation retest

The controller says one plain-language instruction (`Go to x=<X>, y=<Y>, z=<Z>. Keep going until you are there; if the way is blocked, find another way. Say "arrived" when you are standing there.`) and never speaks again; the model drives. Agents are in survival on a natural seed-0 world, difficulty peaceful. Ends: arrived (within 5 blocks for 3 s), gave_up (120 s without 2 blocks of movement and no model request), timeout (600 s). Topo's probe profile sets `topography_routing: true`.

```powershell
# scan a 1536x1536 region around spawn in 4-block cells and pick the routes
node probe/nav_scan.mjs [--region 2560] [--force] [--pick-only]
# run: NC and NR cold; NL1 and NL2 cold and seen (seen = teleport along the land detour first)
node probe/run.mjs --tasks nav [--tasks NL1,NL2] [--nav-variants cold,seen] [--agents Topo] --runs 3 --feed bot --build release --results <name>
# summary table, route facts, rules R1-R4 and the verdict
node probe/report.mjs probe/results/<name> --nav     # writes nav-summary.md
```

Needs `MC_TEST_SERVER_JAR`. Files: `nav_scan.mjs` (scan), `nav_pick.mjs` (picks NC no water, NR river, NL1 lake with longest water run below 120 blocks, NL2 at or above 120, nearest spawn first), `nav_tasks.json` (the picked routes), `natural_map.json` (the scan output; gitignored), `nav_run.mjs` (one trip: start, instruction, end detection, trip log), `nav_verdict.mjs` (R1 to R4 and the verdict), and `report.mjs --nav` (formats them).

Verdict rules, per task-variant and agent (A arrivals of 3, D deaths, G gave-ups, "went around" = water time <= 10 s):

- R1 completes the task: every task-variant A_topo >= A_vanilla - 1, and total A_topo >= total A_vanilla.
- R2 no extra mistakes: total D_topo <= D_vanilla, total G_topo <= G_vanilla, no Topo error record.
- R3 player-like on the big lake: Topo went around in at least 2 of 3 runs in each NL2 variant.
- R4 cost: median Topo tokens <= 2x Vanilla's.

SHIP ON = all pass; KEEP EXPERIMENTAL = R1 and R2 pass, another fails; WORSE THAN PLAIN = R1 or R2 fails. Time, path and water time are reported, not judged. The verdict is a recommendation.

## Long-route test

1000-block routes on the fixed seed `6542604540806855638` (tasks frozen in `long_tasks.json`; plan and
results in the umbrella repo's `LONG_ROUTE_TEST_PLAN.md`, `LONG_ROUTE_REPORT.md`, `HANDOVER.md`).

```
node probe/run.mjs --tasks scored --agents Topo --runs 3 --feed bot --build release --results <name>
node probe/report.mjs --long probe/results/<a> probe/results/<b> --out summary.md
node probe/nav_tracks.mjs probe/results/<name> --map probe/long_map.json --tasks probe/long_tasks.json
node probe/nav_replay.mjs probe/results/<name> --map probe/long_map.json --tasks probe/long_tasks.json
```

- `--tasks scored` = LC, LW1, LW2, MT (with return leg), MT-seen (MT after a look round its area) and RV
  (ravine); M1 (named places) runs only when named. Single ids and comma lists work too.
- The world is restored from `world-pristine` at every server start (`world_reset.mjs`); with both agents in one
  invocation the order alternates per task.
- A run whose bot restarted before the prompt is retried, not scored. The first run of each task in a fresh
  world usually times out once waiting for Topo's seen ledger and passes on the retry.
- `report.mjs --long` prints arrival rates with 95% Wilson intervals, the Topo - Vanilla difference (Newcombe),
  return legs, tokens per arrival, water, arrival-time spread, the ravine, "ended within 50 blocks",
  near-target restarts, unstuck interruptions and resumes; several folders are pooled.
- `long_fix_rv.mjs` is only for records from before 2026-11-13 (the runner now computes the RV metrics).
