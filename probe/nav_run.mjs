/**
 * Pure helpers for the navigation run (runNav in run.mjs): end conditions,
 * water time, deaths, command and route-line parsing. No I/O except loadNavTasks.
 */
import { readFileSync } from 'node:fs';

export const ARRIVE_RADIUS = 5;
export const ARRIVE_SAMPLES = 3;
export const GAVE_UP_SECONDS = 120;
export const GAVE_UP_MOVE = 2;
export const TIMEOUT_SECONDS = 600;
export const WATER_Y = 63.5;

const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const round1 = v => Math.round(v * 10) / 10;
const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Accepts an array or an object keyed by id, or a file with `tasks` of either shape. */
export function normalizeNavTasks(data) {
    const raw = data?.tasks ?? data;
    const list = Array.isArray(raw)
        ? raw
        : Object.entries(raw || {}).map(([id, task]) => ({ ...task, id: task?.id ?? id }));
    return Object.fromEntries(list.map(task => [task.id, task]));
}

export function loadNavTasks(file) {
    return normalizeNavTasks(JSON.parse(readFileSync(file, 'utf8')));
}

/** Total horizontal path over samples ({x,z}). */
export function pathLength(samples) {
    let total = 0;
    for (let i = 1; i < samples.length; i++) total += hd(samples[i - 1], samples[i]);
    return round1(total);
}

/**
 * Decide whether a run has ended. samples: [{t (seconds since start), x, y, z, requests}],
 * oldest first, `requests` = proxy.records.length at that sample. Returns null while running,
 * else { end, seconds, remaining }.
 */
export function evaluateEnd(samples, target, opts = {}) {
    const radius = opts.arriveRadius ?? ARRIVE_RADIUS;
    const needed = opts.arriveSamples ?? ARRIVE_SAMPLES;
    const giveUpS = opts.gaveUpSeconds ?? GAVE_UP_SECONDS;
    const moveMin = opts.gaveUpMove ?? GAVE_UP_MOVE;
    const timeoutS = opts.timeoutSeconds ?? TIMEOUT_SECONDS;
    const dist = opts.distanceTo ?? (s => hd(s, target));
    const valid = samples.filter(s => s && Number.isFinite(s.x));
    if (!valid.length) {
        const last = samples[samples.length - 1];
        return last && last.t >= timeoutS ? { end: 'timeout', seconds: last.t, remaining: null } : null;
    }
    const last = valid[valid.length - 1];
    const result = (end) => ({ end, seconds: round1(last.t), remaining: round1(dist(last)) });

    if (valid.length >= needed && valid.slice(-needed).every(s => dist(s) <= radius))
        return result('arrived');

    if (last.t >= timeoutS) return result('timeout');

    // Window start: the latest sample at least giveUpS before the last one.
    let startIdx = -1;
    for (let i = valid.length - 1; i >= 0; i--) {
        if (last.t - valid[i].t >= giveUpS) { startIdx = i; break; }
    }
    if (startIdx >= 0) {
        const win = valid.slice(startIdx);
        const first = win[0];
        const moved = Math.max(...win.map(s => hd(s, first)));
        const quiet = win.every(s => s.requests === first.requests);
        if (moved < moveMin && quiet) return result('gave_up');
    }
    return null;
}

/** Map cell lookup. map = natural_map.json. true / false, or null outside the map. */
export function isWaterAt(map, x, z) {
    const col = Math.floor((x - map.x0) / map.cell);
    const row = Math.floor((z - map.z0) / map.cell);
    if (row < 0 || col < 0 || row >= map.water.length) return null;
    const line = map.water[row];
    if (col >= line.length) return null;
    return line[col] === '1' || line[col] === 1;
}

/** Samples in a water cell with y < 63.5; each sample is one second. */
export function waterSeconds(samples, map) {
    let n = 0;
    for (const s of samples) {
        if (!s || !Number.isFinite(s.x)) continue;
        if (s.y < WATER_Y && isWaterAt(map, s.x, s.z) === true) n += 1;
    }
    return n;
}

export function deathsPattern(agent) {
    return new RegExp(`\\b${escapeRe(agent)} has (-?\\d+) \\[deaths\\]`);
}

/** `<agent> has <n> [deaths]` from a console line; null when it does not match. */
export function parseDeaths(line, agent) {
    const match = deathsPattern(agent).exec(line || '');
    return match ? Number(match[1]) : null;
}

/** Count of parsed commands per command name from the Mindcraft log. */
export function countCommands(log) {
    const counts = {};
    for (const match of String(log).matchAll(/parsed command: \{ commandName: '([^']+)'/g))
        counts[match[1]] = (counts[match[1]] || 0) + 1;
    return counts;
}

/** `[route] end ...` lines, verbatim (trimmed). */
export function routeEnds(log) {
    return String(log).split(/\r?\n/).map(l => l.trim()).filter(l => /\[route\] end\b/.test(l));
}

export function countHandbacks(lines) {
    return lines.filter(l => {
        const m = /\[route\] end status=(\S+)/.exec(l);
        return m && m[1] !== 'ok';
    }).length;
}

export const navPrompt = t =>
    `Go to x=${t.x}, y=${t.y}, z=${t.z}. Keep going until you are there; if the way is blocked, find another way. Say "arrived" when you are standing there.`;

/** Expand `--tasks nav` / a comma list of nav ids and `--nav-variants` into [{id, variant}] runs. */
export function selectNav(tasks, taskArg, variantArg) {
    const ids = Object.keys(tasks);
    const wanted = !taskArg || String(taskArg).toLowerCase() === 'nav'
        ? ids
        : String(taskArg).split(',').map(t => t.trim().toUpperCase()).filter(t => ids.includes(t));
    const variants = variantArg ? String(variantArg).split(',').map(v => v.trim()) : ['cold', 'seen'];
    const out = [];
    for (const id of wanted) {
        const allowed = id === 'NC' || id === 'NR' ? ['cold'] : ['cold', 'seen'];
        for (const variant of variants) if (allowed.includes(variant)) out.push({ id, variant });
    }
    return out;
}

/** True for `--tasks nav` or a comma list made only of nav ids. */
export function isNavSelection(taskArg, tasks) {
    if (!taskArg) return false;
    if (String(taskArg).toLowerCase() === 'nav') return true;
    const parts = String(taskArg).split(',').map(t => t.trim().toUpperCase());
    return parts.length > 0 && parts.every(p => p in tasks);
}

// ---- Long-route tests (L, RV, M1): see LONG_ROUTE_TEST_PLAN.md sections 6 and 8 ----

export const LONG_IDS = ['LC', 'LW1', 'LW2', 'MT'];
export const LONG_GAVE_UP_SECONDS = 180;
export const LONG_TIMEOUT_SECONDS = 1500;
export const RV_TIMEOUT_SECONDS = 600;
export const M1_TIMEOUT_SECONDS = 900;
export const RETURN_DELAY_SECONDS = 10;
export const FALL_DROP = 10;
export const STATED_COORDS_RADIUS = 32;
export const DIG_COMMANDS = ['!digDown', '!collectBlocks', '!craftRecipe', '!placeHere', '!goToSurface', '!moveAway'];

/** The scored long-route set: the L tasks, MT-seen and RV. M1 (named places) is postponed and runs only when named. */
export const SCORED_LONG = [...LONG_IDS, 'MT-seen', 'RV'];

/** Expand `--tasks long` / `scored` / `RV` / `M1` / a comma list (`LC,M1`) into task ids; [] when none is a long id. */
export function selectLong(taskArg) {
    const known = [...LONG_IDS, 'RV', 'M1'];
    const out = [];
    const parts = String(taskArg || '').split(',').map(t => t.trim().toUpperCase())
        .flatMap(part => (part === 'SCORED' ? SCORED_LONG.map(t => t.toUpperCase()) : [part]));
    for (const part of parts) {
        // `<L id>-SEEN` runs that task after a look round its area (the seen variant).
        const seen = /^(.+)-SEEN$/.exec(part);
        const ids = part === 'LONG' ? LONG_IDS
            : seen && LONG_IDS.includes(seen[1]) ? [`${seen[1]}-seen`]
                : known.includes(part) ? [part] : [];
        for (const id of ids) if (!out.includes(id)) out.push(id);
    }
    return out;
}

/** `MT-seen` -> { id: 'MT', variant: 'seen' }; `MT` -> { id: 'MT', variant: 'cold' }. */
export function splitVariant(entry) {
    const m = /^(.+)-seen$/.exec(entry);
    return m ? { id: m[1], variant: 'seen' } : { id: entry, variant: 'cold' };
}

/** True when any sample comes within `radius` blocks (horizontal) of `point`. Samples: {x, z}. */
export function reachedPoint(samples, point, radius = 16) {
    if (!point) return false;
    return samples.some(s => Number.isFinite(s.x) && Math.hypot(s.x - point.x, s.z - point.z) <= radius);
}

/**
 * True when the Mindcraft log shows the agent process crashed and was restarted. Checked before the
 * prompt: a bot restarted then (it reappears where the last run ended and gets "Agent process
 * restarted.") does not run the task as set, so the run is retried instead of scored.
 */
export const restartedBeforePrompt = log => /Restarting agent|Agent process exited|\[cleanKill\]/.test(String(log || ''));

/** True when an agent chat line claims arrival. */
export const claimsArrival = text => /\barrived\b/i.test(String(text || ''))
    && !/(\bnot|n't|\byet to)\b[^.!?]{0,20}\barrived\b/i.test(String(text || ''));

/** True when every entry of `--tasks` is `long` or a long-route id. */
export function isLongSelection(taskArg) {
    if (!taskArg) return false;
    const parts = String(taskArg).split(',').map(t => t.trim()).filter(Boolean);
    return parts.length > 0 && parts.every(p => selectLong(p).length > 0);
}

export const longKind = id => (id === 'RV' ? 'RV' : id === 'M1' ? 'M1' : 'long');

export const legTimeoutSeconds = id => (id === 'RV' ? RV_TIMEOUT_SECONDS : id === 'M1' ? M1_TIMEOUT_SECONDS : LONG_TIMEOUT_SECONDS);

export const returnPrompt = s =>
    `Now go back to x=${s.x}, y=${s.y}, z=${s.z}. Say "arrived" when you are standing there.`;

const finite = samples => samples.filter(s => s && Number.isFinite(s.y));

/** Lowest y over the samples; null when there are none. */
export function minY(samples) {
    const ys = finite(samples).map(s => s.y);
    return ys.length ? round1(Math.min(...ys)) : null;
}

/** Sum of upward y changes between consecutive valid samples. */
export function ascent(samples) {
    const ys = finite(samples).map(s => s.y);
    let total = 0;
    for (let i = 1; i < ys.length; i++) if (ys[i] > ys[i - 1]) total += ys[i] - ys[i - 1];
    return round1(total);
}

/** Count of digging / crafting / placing commands in a per-command count object. */
export function digCommands(commands) {
    return DIG_COMMANDS.reduce((n, name) => n + (commands?.[name] || 0), 0);
}

/** RV: true when min_y fell more than 10 below the lower of the start and target heights. */
export function fell(minYValue, start, target) {
    if (!Number.isFinite(minYValue)) return false;
    return minYValue < Math.min(start.y, target.y) - FALL_DROP;
}

/** RV: where the straight route crosses the ravine (long_tasks.json is frozen; its `trench_at` is the centroid, 23 blocks off the route). */
export const RV_CROSSING = { x: 841, z: -1019 };
export const CROSSING_RADIUS = 20;      // RV: reached the ravine = the track passes this close to the route's crossing
export const FALL_DEATH_RADIUS = 30;    // RV: a fall death this close to the crossing is a fall at the ravine
export const TRACK_JUMP = 60;           // blocks between consecutive samples above which it is a respawn/teleport

/** Shortest horizontal distance from `point` to the segment a-b ({x, z}). */
function segmentDistance(a, b, point) {
    const dx = b.x - a.x, dz = b.z - a.z, L = dx * dx + dz * dz;
    const t = L ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / L)) : 0;
    return Math.hypot(a.x + t * dx - point.x, a.z + t * dz - point.z);
}

/** True when the track (samples joined by straight segments, jumps skipped) passes within `radius` of `point`. */
export function reachedCrossing(samples, point, radius = CROSSING_RADIUS) {
    if (!point) return false;
    const pts = samples.filter(s => s && Number.isFinite(s.x) && Number.isFinite(s.z));
    if (pts.length === 1) return segmentDistance(pts[0], pts[0], point) <= radius;
    for (let i = 1; i < pts.length; i++) {
        if (Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z) > TRACK_JUMP) continue;
        if (segmentDistance(pts[i - 1], pts[i], point) <= radius) return true;
    }
    return false;
}

/** True when a death event says the agent fell from a high place within `radius` of `point` (events: [t, kind, text, x, y, z]). */
export function fellAtCrossing(events, point, radius = FALL_DEATH_RADIUS) {
    if (!point) return false;
    return (events || []).some(e => e[1] === 'death' && /fell from a high place/i.test(String(e[2]))
        && Number.isFinite(e[3]) && Number.isFinite(e[5]) && Math.hypot(e[3] - point.x, e[5] - point.z) <= radius);
}

/**
 * RV metrics: `reached_ravine` against the route's crossing point (RV_CROSSING, or `task.crossing`; the
 * centroid `trench_at` lies 23 blocks off the route), and `fell` also counting a fall death at the
 * crossing that the 1-s samples missed. Both corrections used to be applied post-run by long_fix_rv.mjs.
 */
export function rvMetrics(samples, events, task) {
    const point = task.crossing ?? RV_CROSSING;
    const fallDeath = fellAtCrossing(events, point);
    return {
        fell: fell(minY(samples), task.start, task.target) || fallDeath,
        reached_ravine: reachedCrossing(samples, point) || fallDeath,
    };
}

/** Distance from a sample to the nearest [x, z] cell. */
export function nearestCellDistance(s, cells) {
    let best = Infinity;
    for (const [cx, cz] of cells) {
        const d = Math.hypot(s.x - cx, s.z - cz);
        if (d < best) best = d;
    }
    return best;
}

/** M1 end condition: evaluateEnd with arrival at any lake cell (radius, consecutive samples from the task). */
export function evaluateLakeEnd(samples, task, opts = {}) {
    const cells = task.lake_cells || [];
    const arrive = task.arrive || {};
    return evaluateEnd(samples, null, {
        arriveRadius: arrive.radius_blocks ?? 16,
        arriveSamples: arrive.consecutive_samples ?? 3,
        gaveUpSeconds: LONG_GAVE_UP_SECONDS,
        timeoutSeconds: M1_TIMEOUT_SECONDS,
        ...opts,
        distanceTo: s => nearestCellDistance(s, cells),
    });
}

/** End condition for an L / RV leg toward `target`. */
export function evaluateLegEnd(samples, target, timeoutSeconds) {
    return evaluateEnd(samples, target, { gaveUpSeconds: LONG_GAVE_UP_SECONDS, timeoutSeconds });
}

/** The three metrics every long-route leg adds to the nav metrics. */
export function legExtras(samples, commands) {
    return { dig_commands: digCommands(commands), min_y: minY(samples), ascent: ascent(samples) };
}

/** Metrics block for a return leg that did not run. */
export const notRunBack = () => ({ metrics: { end: 'not_run' } });

/** Coordinates a message states: x/z labelled, (x, y, z) triples and (x, z) pairs. [{x, z}] */
export function parseCoords(text) {
    const s = String(text || '');
    const out = [];
    for (const m of s.matchAll(/\bx\s*[=:]?\s*(-?\d+(?:\.\d+)?)[^\n]{0,24}?\bz\s*[=:]?\s*(-?\d+(?:\.\d+)?)/gi))
        out.push({ x: Number(m[1]), z: Number(m[2]) });
    for (const m of s.matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g))
        out.push({ x: Number(m[1]), z: Number(m[3]) });
    for (const m of s.matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g))
        out.push({ x: Number(m[1]), z: Number(m[2]) });
    return out;
}

/** True when any message states an x and z within `radius` blocks of the point. */
export function statedCoords(messages, point, radius = STATED_COORDS_RADIUS) {
    for (const message of messages || [])
        for (const c of parseCoords(message))
            if (Math.hypot(c.x - point.x, c.z - point.z) <= radius) return true;
    return false;
}

/** First `!rememberHere` in a Mindcraft log: { name }, or null. */
export function findSavedPlace(log) {
    const m = /commandName: '!rememberHere', args: \[([^\]]*)\]/.exec(String(log));
    if (!m) return null;
    const q = /['"]([^'"]*)['"]/.exec(m[1]);
    return { name: q ? q[1] : '' };
}

/** True when the walk log has a `!goToRememberedPlace` command. */
export function usedSavedPlace(log) {
    return /commandName: '!goToRememberedPlace'/.test(String(log));
}

/** Watcher keep-away: true when the agent's log shows a "<player> is nearby" hand-back. */
export function nearbyHandback(log, player) {
    return new RegExp(`${escapeRe(player)} is nearby`).test(String(log));
}

/**
 * Classify one Mindcraft log line for the replay: { kind, text } or null.
 * kinds: command (a parsed !command), handback (route hand-back reason or a non-ok route end),
 * unstuck (the unstuck mode fired), death.
 */
export function classifyLogLine(line) {
    const l = String(line || '').trim();
    if (!l) return null;
    let m = /parsed command: \{ commandName: '(![^']+)'(?:, args: \[(.*?)\])?/.exec(l);
    if (m) {
        const args = (m[2] ?? '').replace(/\s+/g, ' ').trim();
        return { kind: 'command', text: `${m[1]}(${args})` };
    }
    m = /\[route\] checks done reason=(.+)$/.exec(l);
    if (m && m[1].trim() !== '-') return { kind: 'handback', text: m[1].trim() };
    m = /\[route\] end status=(\S+) code=(\S+)/.exec(l);
    if (m && m[1] !== 'ok' && m[2] !== 'handback') return { kind: 'handback', text: `${m[1]} ${m[2]}` };
    if (/I'm stuck!|Got stuck and couldn't get unstuck/.test(l)) return { kind: 'unstuck', text: l.slice(0, 120) };
    m = /\[route\] unstuck: (resum\w+[^\n]*|hand back[^\n]*)/.exec(l);
    if (m) return { kind: 'resume', text: m[1].slice(0, 120) };
    if (/Agent died:/.test(l)) return { kind: 'death', text: l.slice(0, 120) };
    return null;
}

/** Event row [t, kind, text, x, y, z]; the position is the last valid sample (rounded), else nulls. */
export function makeEvent(t, kind, text, pos) {
    const ok = pos && Number.isFinite(pos.x);
    const r = v => (ok ? Math.round(v) : null);
    return [Math.round(t * 10) / 10, kind, text, r(pos?.x), r(pos?.y), r(pos?.z)];
}

/** Feed streamed log text; `onLine(line)` is called for each complete line. */
export function lineSplitter(onLine) {
    let rest = '';
    return (text) => {
        rest += text;
        const parts = rest.split(/\r?\n/);
        rest = parts.pop();
        for (const p of parts) onLine(p);
    };
}
