/**
 * Long-route test claims (LONG_ROUTE_TEST_PLAN.md section 8). Each claim stands or
 * falls alone: "supported" or "not shown", with its numbers. Time is reported, never judged.
 *
 *   evaluate(records) -> { claims, cells, m1, nonArrivals, errors }
 *   node probe/long_verdict.mjs <results-dir>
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
            nonArrivals.push({ task: r.task, agent: r.agent, run: r.run, leg: l.leg, end: l.metrics.end ?? 'unknown', routeTail: (l.metrics.route_results ?? []).slice(-3) });
        }
        if (r.back?.metrics?.end === 'not_run') nonArrivals.push({ task: r.task, agent: r.agent, run: r.run, leg: 'back', end: 'not_run', routeTail: [] });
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
    return readdirSync(dir).filter(n => n.endsWith('.json')).map(n => {
        try { return JSON.parse(readFileSync(path.join(dir, n), 'utf8')); } catch { return null; }
    }).filter(Boolean);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const dir = process.argv[2];
    if (!dir) { console.error('usage: node probe/long_verdict.mjs <results-dir>'); process.exit(1); }
    for (const cl of evaluate(loadDir(path.resolve(dir))).claims) console.log(`${cl.status.padEnd(9)} ${cl.name}  ${JSON.stringify(cl.numbers)}`);
}
