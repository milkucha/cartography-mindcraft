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

## One-time world setup

```powershell
$env:MC_TEST_SERVER_JAR = "C:\path\to\server-1.20.1.jar"
$env:MC_TEST_WORLD_DIR  = "C:\path\to\probe-server"   # optional, has a default
node probe/world_setup.mjs
```

Seed 0, spawn (-26, -2). The script generates the fixtures with server commands
and writes `probe/world.json`:

- N1: target (450, 65, -2), ~476 blocks east across water.
- N2: target (50, 86, -200), ~198 blocks north over land.
- N3: cobblestone stair corridor (stairs + full-block treads, fenced sides) at
  x=8..12, ending on a platform at (10, 74, -36).
- P2: a flat 9x9 grass site at (-33..-25, -40..-32).
- P1/P3 ground truth is read from the save by the runner (a separate save-fed
  service on `--truth-port`, default 8091).

## Run

Baseline (existing feed: service reads the save):

```powershell
node probe/run.mjs --tasks all --runs 3 --feed save --build baseline `
  --mindcraft <integration checkout> --service <service checkout> `
  --world $env:MC_TEST_WORLD_DIR
```

Release (bot feed, no save, no plugin):

```powershell
node probe/run.mjs --tasks all --runs 3 --feed bot --build release `
  --mindcraft <release checkout> --service <service checkout> `
  --world $env:MC_TEST_WORLD_DIR
```

Useful options: `--tasks N1,P2`, `--agents Topo`, `--runs 1`, `--port`,
`--truth-port`, `--proxy-port`, `--mindserver-port`.

Results go to `probe/results/<date>-<build>/*.json`; `probe/report.mjs` prints
the Markdown table.

## How the numbers are produced

- Scripted tasks (N1..N3): a plain Mineflayer controller types
  `!goToCoordinates(...)` as player chat. Mindcraft executes a player-typed
  command without a model turn. The controller samples the agent's position once
  a second: arrival is within 3 horizontal blocks; a stuck event is 15 s with
  less than 2 blocks of movement; path length sums the samples.
- Model tasks (P1..P3): the controller chats the question; the agent's replies
  are captured, and tokens come from the logging proxy the profile points at
  (`probe/proxy.mjs`). P1 checks direction (45 degrees) and distance (30%);
  P2 checks the final position against the save's flat 9x9 sites; P3 scores a
  fixed checklist (water, hills, trees, structures).
- Each run gets a fresh service database and a fresh Mindcraft world namespace.
  Player data persists in the server save, so the runner teleports both bots to
  the fixed spawn at the start of every run.

## Notes

- The baseline (`agent-system`) build exposes native tools outside
  `executeCommand`'s topography gate. The runner adds the topography commands to
  `blocked_actions` for Vanilla/Eyes so the controls stay plain.
- `world.getColumns()` returns string chunk coordinates. The seen reporter and
  the feed coerce them with `Number()`; without that the attach-time rescan
  silently drops every column on the baseline.
