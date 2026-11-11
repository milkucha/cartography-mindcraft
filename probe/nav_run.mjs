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
    const valid = samples.filter(s => s && Number.isFinite(s.x));
    if (!valid.length) {
        const last = samples[samples.length - 1];
        return last && last.t >= timeoutS ? { end: 'timeout', seconds: last.t, remaining: null } : null;
    }
    const last = valid[valid.length - 1];
    const result = (end) => ({ end, seconds: round1(last.t), remaining: round1(hd(last, target)) });

    if (valid.length >= needed && valid.slice(-needed).every(s => hd(s, target) <= radius))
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
