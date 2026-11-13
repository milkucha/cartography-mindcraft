/**
 * Long-route test results. `rates(records)` is what the report shows: per task and overall, arrival
 * rates with 95% Wilson intervals, the Topo - Vanilla difference (Newcombe interval), and the other
 * rates the plan asks for. `evaluate(records)` keeps the per-task counts and the old pass-bar claims
 * (LONG_ROUTE_TEST_PLAN.md section 8) for earlier reports; the report no longer prints the claims.
 *
 *   node probe/long_verdict.mjs <results-dir> [<results-dir> ...]   (several folders are pooled)
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LONG_TASKS = ['LC', 'LW1', 'LW2', 'MT'];
/** Rows of the per-task table: the cold tasks, then the seen variant (MT-seen), RV and M1. */
export const TABLE_TASKS = [...LONG_TASKS, 'MT-seen', 'RV', 'M1'];
export const AGENTS = ['Vanilla', 'Topo'];

export const median = values => {
    const list = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (list.length === 0) return null;
    const mid = Math.floor(list.length / 2);
    return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
};
export const spread = values => {
    const list = values.filter(v => Number.isFinite(v));
    if (list.length === 0) return null;
    const med = median(list);
    return med ? (Math.max(...list) - Math.min(...list)) / med : 0;
};
const sum = values => values.reduce((a, v) => a + (Number.isFinite(v) ? v : 0), 0);
const round = v => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

/** Scored legs of a record; not_run back legs and error records give none. */
export function legsOf(r) {
    if (!r || r.error || !r.metrics) return [];
    const legs = [{ leg: r.kind === 'M1' ? 'walk' : 'out', metrics: r.metrics, tokens: r.tokens }];
    if (r.back?.metrics && r.back.metrics.end !== 'not_run') legs.push({ leg: 'back', metrics: r.back.metrics, tokens: r.back.tokens });
    return legs;
}

const kindOf = r => r.kind ?? (LONG_TASKS.includes(r.task) ? 'long' : r.task === 'RV' ? 'RV' : r.task === 'M1' ? 'M1' : null);

export function evaluate(records) {
    // A seen-variant run is its own row (`<task>-seen`, kind "seen") and never enters the cold claims.
    records = records.map(r => (r && r.variant === 'seen' ? { ...r, task: `${r.task}-seen`, kind: 'seen' } : r));
    const errors = records.filter(r => r?.error).map(r => ({ task: r.task, agent: r.agent, run: r.run, error: r.error }));
    const good = records.filter(r => r && !r.error && r.metrics && AGENTS.includes(r.agent) && kindOf(r));
    const pick = (kind, agent) => good.filter(r => kindOf(r) === kind && r.agent === agent);

    const cells = {};
    for (const task of TABLE_TASKS) {
        for (const agent of AGENTS) {
            const runs = good.filter(r => r.task === task && r.agent === agent);
            if (!runs.length) continue;
            const legs = runs.flatMap(legsOf);
            const outs = legs.filter(l => l.leg !== 'back');
            const backs = legs.filter(l => l.leg === 'back');
            const arrivedOut = outs.filter(l => l.metrics.arrived);
            (cells[task] ??= {})[agent] = {
                runs: runs.length,
                outArrived: arrivedOut.length,
                backRuns: backs.length,
                backArrived: backs.filter(l => l.metrics.arrived).length,
                medianSeconds: median(arrivedOut.map(l => l.metrics.seconds)),
                medianBackSeconds: median(backs.filter(l => l.metrics.arrived).map(l => l.metrics.seconds)),
                spread: spread(arrivedOut.map(l => l.metrics.seconds)),
                deaths: sum(legs.map(l => l.metrics.deaths)),
                gaveUp: legs.filter(l => l.metrics.end === 'gave_up').length,
                tokens: sum(legs.map(l => l.tokens?.total)),
                digCommands: sum(legs.map(l => l.metrics.dig_commands)),
                medianAscent: median(outs.map(l => l.metrics.ascent)),
                medianWater: median(outs.map(l => l.metrics.water_seconds ?? 0)),
                falls: outs.filter(l => l.metrics.fell).length,
                reachedRavine: outs.filter(l => l.metrics.reached_ravine).length,
                claimedWrong: outs.filter(l => l.metrics.claimed_arrival && !l.metrics.arrived).length,
            };
        }
    }

    const c = (task, agent) => cells[task]?.[agent];
    const total = (agent, f) => LONG_TASKS.reduce((a, t) => a + (c(t, agent) ? f(c(t, agent)) : 0), 0);
    const claims = [];
    const add = (id, name, supported, numbers, note) => claims.push({ id, name, status: supported ? 'supported' : 'not shown', numbers, note });

    {
        const t = total('Topo', x => x.outArrived), v = total('Vanilla', x => x.outArrived);
        add('gets_there', 'Gets there on long trips', t >= v && t >= 11,
            { topoArrived: t, vanillaArrived: v, topoOutboundLegs: total('Topo', x => x.runs) }, 'Topo arrivals >= Vanilla and >= 11 of 12 outbound legs');
    }
    {
        const mt = total('Topo', x => x.deaths + x.gaveUp), mv = total('Vanilla', x => x.deaths + x.gaveUp);
        const dt = total('Topo', x => x.digCommands), dv = total('Vanilla', x => x.digCommands);
        add('fewer_mistakes', 'Fewer mistakes', mt <= mv && dt <= dv,
            { topoDeathsPlusGaveUp: mt, vanillaDeathsPlusGaveUp: mv, topoDig: dt, vanillaDig: dv }, 'deaths + give-ups and dig commands, all L legs');
    }
    {
        const per = LONG_TASKS.map(task => ({ task, topo: round(c(task, 'Topo')?.spread ?? null), vanilla: round(c(task, 'Vanilla')?.spread ?? null) }))
            .map(p => ({ ...p, ok: p.topo !== null && p.vanilla !== null && p.topo <= p.vanilla }));
        const ok = per.filter(p => p.ok).length;
        add('consistent', 'Consistent', ok >= 3, { tasksTopoAtMostVanilla: ok, per }, 'Topo spread <= Vanilla on at least 3 of 4 L tasks (both need arrivals)');
    }
    {
        const all = agent => sum(good.filter(r => r.agent === agent).flatMap(legsOf).map(l => l.tokens?.total));
        const t = all('Topo'), v = all('Vanilla');
        add('token_economy', 'Token economy', t > 0 && v > 0 && t <= v, { topo: t, vanilla: v }, 'tokens summed over all scored legs (out + back)');
    }
    {
        const per = ['LW1', 'LW2'].map(task => {
            const t = c(task, 'Topo')?.medianWater ?? null, v = c(task, 'Vanilla')?.medianWater ?? null;
            const applies = v !== null && v >= 10;
            return { task, topo: t, vanilla: v, applies, ok: applies && t !== null && t <= v / 2 };
        });
        const applicable = per.filter(p => p.applies);
        add('round_water', 'Goes round water', applicable.length > 0 && applicable.every(p => p.ok), { per }, 'median water s at most half Vanilla (Vanilla >= 10 s)');
    }
    {
        const t = c('MT-seen', 'Topo')?.medianAscent ?? null, v = c('MT-seen', 'Vanilla')?.medianAscent ?? null;
        add('low_road', 'Takes the low road', t !== null && v !== null && v > 0 && t <= 0.6 * v,
            { topo: t, vanilla: v, ratio: t !== null && v ? round(t / v) : null }, 'MT-seen median ascent <= 60% of Vanilla');
    }
    {
        const t = c('RV', 'Topo')?.falls ?? null, v = c('RV', 'Vanilla')?.falls ?? null;
        add('ravine', 'Avoids the ravine', t !== null && v !== null && t < v,
            { topoFell: t, vanillaFell: v, topoReached: c('RV', 'Topo')?.reachedRavine ?? 0, vanillaReached: c('RV', 'Vanilla')?.reachedRavine ?? 0, topoRuns: c('RV', 'Topo')?.runs ?? 0, vanillaRuns: c('RV', 'Vanilla')?.runs ?? 0 }, 'Topo falls on fewer RV runs than Vanilla; if neither falls, not shown');
    }
    {
        const outA = total('Topo', x => x.outArrived), backA = total('Topo', x => x.backArrived), backRuns = total('Topo', x => x.backRuns);
        const secs = leg => median(pick('long', 'Topo').flatMap(legsOf).filter(l => l.leg === leg && l.metrics.arrived).map(l => l.metrics.seconds));
        const outMed = secs('out'), backMed = secs('back');
        add('uses_seen', 'Uses what it has seen', backRuns > 0 && backA >= outA && outMed !== null && backMed !== null && backMed <= 1.1 * outMed,
            { backArrived: backA, outArrived: outA, backMedianSeconds: backMed, outMedianSeconds: outMed }, 'return arrivals >= outbound arrivals and return median <= 1.1 x outbound median');
    }
    const m1 = m1Breakdown(good.filter(r => kindOf(r) === 'M1'));
    {
        const t = c('M1', 'Topo'), v = c('M1', 'Vanilla');
        const tn = t?.runs ?? 0, vn = v?.runs ?? 0, ta = t?.outArrived ?? 0, va = v?.outArrived ?? 0;
        add('remembers', 'Remembers places', tn > 0 && ta / tn >= 2 / 3 && (vn === 0 ? ta > 0 : ta / tn > va / vn),
            { topo: `${ta}/${tn}`, vanilla: `${va}/${vn}` }, 'M1: Topo arrives >= 2/3 and more often than Vanilla');
    }

    const nonArrivals = [];
    for (const r of good) {
        for (const l of legsOf(r)) {
            if (l.metrics.arrived) continue;
            nonArrivals.push({ task: r.task, agent: r.agent, run: r.run, batch: r.batch, leg: l.leg, end: l.metrics.end ?? 'unknown', routeTail: (l.metrics.route_results ?? []).slice(-3) });
        }
        if (r.back?.metrics?.end === 'not_run') nonArrivals.push({ task: r.task, agent: r.agent, run: r.run, batch: r.batch, leg: 'back', end: 'not_run', routeTail: [] });
    }
    return { claims, cells, m1, nonArrivals, errors };
}

/** Per agent M1 split by saved_place / stated_coords / used_saved_place (section 6.4). */
export function m1Breakdown(runs) {
    const out = {};
    for (const agent of AGENTS) {
        const rs = runs.filter(r => r.agent === agent && !r.error);
        if (!rs.length) continue;
        const cnt = f => {
            const yes = rs.filter(f);
            return { n: yes.length, arrived: yes.filter(r => r.metrics?.arrived).length };
        };
        out[agent] = {
            runs: rs.length,
            arrived: rs.filter(r => r.metrics?.arrived).length,
            saved_place: cnt(r => !!r.m1?.saved_place),
            no_saved_place: cnt(r => !r.m1?.saved_place),
            stated_coords: cnt(r => !!r.m1?.stated_coords),
            used_saved_place: cnt(r => !!r.m1?.used_saved_place),
        };
    }
    return out;
}

export function loadDir(dir) {
    const batch = path.basename(dir);
    return readdirSync(dir).filter(n => n.endsWith('.json')).map(n => {
        try { return { ...JSON.parse(readFileSync(path.join(dir, n), 'utf8')), batch }; } catch { return null; }
    }).filter(Boolean);
}

/** Records from several results folders, pooled (each record carries `batch`, its folder name). */
export const loadDirs = dirs => dirs.flatMap(d => loadDir(d));

// ---- rates ----
const Z = 1.96;

/** 95% Wilson score interval for k successes in n trials: {k, n, p, lo, hi} (fractions), p null when n is 0. */
export function wilson(k, n) {
    if (!n) return { k, n, p: null, lo: null, hi: null };
    const p = k / n, z2 = Z * Z;
    const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
    const half = (Z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / (1 + z2 / n);
    return { k, n, p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

/** Difference a.p - b.p with Newcombe's hybrid score interval (from the two Wilson intervals). */
export function difference(a, b) {
    if (a.p === null || b.p === null) return { d: null, lo: null, hi: null };
    const d = a.p - b.p;
    return {
        d,
        lo: d - Math.sqrt((a.p - a.lo) ** 2 + (b.hi - b.p) ** 2),
        hi: d + Math.sqrt((a.hi - a.p) ** 2 + (b.p - b.lo) ** 2),
    };
}

/** Tasks in the pooled rates: everything in the table except M1 (postponed). */
export const RATE_TASKS = TABLE_TASKS.filter(t => t !== 'M1');
export const DRY_WATER_SECONDS = 2;   // "crossed without swimming": at most this many seconds in water
export const CLOSE_BLOCKS = 50;       // "ended within 50 blocks" of the leg's target (fixed 2026-11-13, before the 10-pass run)
export const NEAR_TARGET = 96;        // a go-to re-issued within this of the target is a near-target restart
                                      // (route_travel's NEAR_DISTANCE: nearer than this Mindcraft's own pathfinder walks)
const GOTO = /^!goTo(Coordinates|RememberedPlace)\b/;

/** Leg targets per task id from long_tasks.json data: { LC: { out: {x, z}, back: {x, z} }, ... } (seen rows share their task's). */
export function legTargets(longTasks) {
    const out = {};
    for (const t of longTasks?.tasks ?? []) {
        if (!t.start || !t.target) continue;
        out[t.id] = out[`${t.id}-seen`] = { out: t.target, back: t.start };
    }
    return out;
}

const ARRIVE_BLOCKS = 5;   // the harness's arrival radius: a go-to from closer is a final touch, not a restart

/**
 * Model go-to commands re-issued after an interruption (unstuck, a hand-back, a death) while more than
 * ARRIVE_BLOCKS and at most NEAR_TARGET from `target`. The leg's first go-to never counts. Events: [t, kind, text, x, y, z].
 */
export function nearTargetRestarts(events, target) {
    if (!target) return 0;
    let seenGoto = false, cut = false, n = 0;
    for (const e of events || []) {
        if (!Array.isArray(e)) continue;
        if (e[1] === 'unstuck' || e[1] === 'handback' || e[1] === 'death') { cut = true; continue; }
        if (e[1] !== 'command' || !GOTO.test(String(e[2]))) continue;
        if (seenGoto && cut && Number.isFinite(e[3]) && Number.isFinite(e[5])) {
            const d = Math.hypot(e[3] - target.x, e[5] - target.z);
            if (d > ARRIVE_BLOCKS && d <= NEAR_TARGET) n++;
        }
        seenGoto = true;
        cut = false;
    }
    return n;
}

const outLeg = r => legsOf(r).find(l => l.leg !== 'back');
const backLeg = r => legsOf(r).find(l => l.leg === 'back');
const legEvents = (r, leg) => (leg === 'back' ? r.back?.events : r.events) ?? [];
const countEvents = (r, kind) => [r.events, r.back?.events].flat().filter(e => Array.isArray(e) && e[1] === kind).length;

/**
 * Everything the report prints, as rates. Tasks with runs only; `overall` pools RATE_TASKS.
 * - arrival: outbound legs arrived / runs
 * - back: return legs arrived / return legs run (a return leg runs only after an outbound arrival)
 * - tokensPerArrival: tokens of all legs / legs arrived (out and back)
 * - dry: LW1/LW2 outbound arrivals with at most DRY_WATER_SECONDS in water / outbound arrivals
 * - times: Topo's arrived outbound seconds (median, min, max, spread)
 * - ravine: RV falls / runs and approaches (reached the crossing) / runs
 * - close: outbound legs that ended within CLOSE_BLOCKS of the target / outbound legs
 * - restartArrivals: arrived legs (out and back) that needed a model go-to re-issued within NEAR_TARGET of the
 *   target / arrived legs; restarts counts those commands over all legs. Needs `targets` (legTargets()).
 */
export function rates(records, { targets = {} } = {}) {
    records = records.map(r => (r && r.variant === 'seen' ? { ...r, task: `${r.task}-seen`, kind: 'seen' } : r));
    const good = records.filter(r => r && !r.error && r.metrics && AGENTS.includes(r.agent) && kindOf(r));
    const errors = records.filter(r => r?.error).map(r => ({ task: r.task, agent: r.agent, run: r.run, batch: r.batch, error: r.error }));
    const runsOf = (task, agent) => good.filter(r => r.task === task && r.agent === agent);
    const tasks = RATE_TASKS.filter(t => AGENTS.some(a => runsOf(t, a).length));

    const block = runs => {
        const outs = runs.map(outLeg).filter(Boolean);
        const backs = runs.map(backLeg).filter(Boolean);
        const legs = runs.flatMap(legsOf);
        const arrivedLegs = legs.filter(l => l.metrics.arrived).length;
        const tokens = sum(legs.map(l => l.tokens?.total));
        const seconds = outs.filter(l => l.metrics.arrived).map(l => l.metrics.seconds);
        // near-target restarts, per leg of every run
        const legRestarts = runs.flatMap(r => legsOf(r).map(l => ({
            arrived: !!l.metrics.arrived,
            n: nearTargetRestarts(legEvents(r, l.leg), targets[r.task]?.[l.leg === 'back' ? 'back' : 'out']),
        })));
        const arrivedLegList = legRestarts.filter(x => x.arrived);
        return {
            close: wilson(outs.filter(l => Number.isFinite(l.metrics.remaining) && l.metrics.remaining <= CLOSE_BLOCKS).length, outs.length),
            restarts: sum(legRestarts.map(x => x.n)),
            restartArrivals: wilson(arrivedLegList.filter(x => x.n > 0).length, arrivedLegList.length),
            runs: runs.length,
            arrival: wilson(outs.filter(l => l.metrics.arrived).length, outs.length),
            back: wilson(backs.filter(l => l.metrics.arrived).length, backs.length),
            tokens,
            tokensPerArrival: arrivedLegs ? tokens / arrivedLegs : null,
            times: { median: median(seconds), min: seconds.length ? Math.min(...seconds) : null, max: seconds.length ? Math.max(...seconds) : null, spread: spread(seconds) },
            deaths: sum(legs.map(l => l.metrics.deaths)),
            gaveUp: legs.filter(l => l.metrics.end === 'gave_up').length,
            unstuck: sum(runs.map(r => countEvents(r, 'unstuck'))),
            resumed: sum(runs.map(r => [r.events, r.back?.events].flat().filter(e => Array.isArray(e) && e[1] === 'resume' && /^resuming/.test(String(e[2]))).length)),
        };
    };

    const perTask = {};
    for (const task of tasks) {
        perTask[task] = {};
        for (const agent of AGENTS) {
            const runs = runsOf(task, agent);
            if (runs.length) perTask[task][agent] = block(runs);
        }
        const t = perTask[task].Topo, v = perTask[task].Vanilla;
        perTask[task].diff = t && v ? difference(t.arrival, v.arrival) : null;
        perTask[task].topoAtLeastVanilla = t && v && t.arrival.p !== null && v.arrival.p !== null ? t.arrival.p >= v.arrival.p : null;
    }
    const overall = {};
    for (const agent of AGENTS) {
        const runs = good.filter(r => r.agent === agent && tasks.includes(r.task));
        if (runs.length) overall[agent] = block(runs);
    }
    overall.diff = overall.Topo && overall.Vanilla ? difference(overall.Topo.arrival, overall.Vanilla.arrival) : null;
    const compared = tasks.filter(t => perTask[t].topoAtLeastVanilla !== null);
    const atLeast = { n: compared.filter(t => perTask[t].topoAtLeastVanilla).length, of: compared.length };

    const dry = {};
    for (const task of ['LW1', 'LW2']) {
        for (const agent of AGENTS) {
            const arrived = runsOf(task, agent).map(outLeg).filter(l => l?.metrics.arrived);
            if (!runsOf(task, agent).length) continue;
            (dry[task] ??= {})[agent] = wilson(arrived.filter(l => (l.metrics.water_seconds ?? 0) <= DRY_WATER_SECONDS).length, arrived.length);
        }
    }
    const ravine = {};
    for (const agent of AGENTS) {
        const outs = runsOf('RV', agent).map(outLeg).filter(Boolean);
        if (!outs.length) continue;
        ravine[agent] = { falls: wilson(outs.filter(l => l.metrics.fell).length, outs.length), approached: wilson(outs.filter(l => l.metrics.reached_ravine).length, outs.length) };
    }
    const batches = [...new Set(good.map(r => r.batch).filter(Boolean))];
    const commits = [...new Set(good.map(r => `${r.fork_commit ?? '?'} / ${r.service_commit ?? '?'}`))];
    return { tasks, perTask, overall, atLeast, dry, ravine, batches, commits, errors };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const dirs = process.argv.slice(2).filter(a => !a.startsWith('--'));
    if (!dirs.length) { console.error('usage: node probe/long_verdict.mjs <results-dir> [<results-dir> ...]'); process.exit(1); }
    const res = rates(loadDirs(dirs.map(d => path.resolve(d))));
    const pct = w => (w.p === null ? '-' : `${Math.round(w.p * 100)}% (${w.k}/${w.n})`);
    for (const task of res.tasks) console.log(`${task.padEnd(8)} Topo ${pct(res.perTask[task].Topo?.arrival ?? wilson(0, 0))}  Vanilla ${pct(res.perTask[task].Vanilla?.arrival ?? wilson(0, 0))}`);
    console.log(`overall  Topo ${pct(res.overall.Topo?.arrival ?? wilson(0, 0))}  Vanilla ${pct(res.overall.Vanilla?.arrival ?? wilson(0, 0))}; Topo at least as good on ${res.atLeast.n} of ${res.atLeast.of} tasks`);
}
