/**
 * Navigation retest verdict (reported only, nothing is changed because of it).
 *
 *   summarise(records) -> { cells, expected, missing, errors }
 *   verdict(summary)   -> { rules, verdict, missing }
 */
export const TASK_VARIANTS = ['NC-cold', 'NR-cold', 'NL1-cold', 'NL1-seen', 'NL2-cold', 'NL2-seen'];

export const median = values => {
    const list = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (list.length === 0) return null;
    const mid = Math.floor(list.length / 2);
    return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
};

export const keyOf = r => (r.variant && !String(r.task).endsWith(`-${r.variant}`) ? `${r.task}-${r.variant}` : String(r.task));
export const WENT_AROUND_WATER_S = 10;
export const BIG_LAKE = ['NL2-cold', 'NL2-seen'];
const agentKey = agent => {
    const a = String(agent).toLowerCase();
    return a === 'topo' ? 'topo' : a === 'vanilla' ? 'vanilla' : null;
};

export function summarise(records) {
    const grouped = {};
    const errors = [];
    for (const r of records) {
        const key = keyOf(r);
        const ag = agentKey(r.agent);
        if (!ag || !TASK_VARIANTS.includes(key)) continue;
        if (r.error) {
            errors.push({ key, agent: r.agent, run: r.run, error: r.error });
            continue;
        }
        ((grouped[key] ??= {})[ag] ??= []).push(r);
    }
    const cells = {};
    for (const [key, byAgent] of Object.entries(grouped)) {
        cells[key] = {};
        for (const [ag, runs] of Object.entries(byAgent)) {
            const arrived = runs.filter(r => r.metrics?.arrived);
            const ends = {};
            for (const r of runs) {
                const e = r.metrics?.end ?? (r.metrics?.arrived ? 'arrived' : 'unknown');
                ends[e] = (ends[e] ?? 0) + 1;
            }
            cells[key][ag] = {
                runs: runs.length,
                A: arrived.length,
                ends,
                Tm: median(arrived.map(r => r.metrics?.seconds)),
                pathM: median(runs.map(r => r.metrics?.path_length)),
                Wm: median(runs.map(r => r.metrics?.water_seconds ?? 0)),
                G: runs.filter(r => r.metrics?.end === 'gave_up').length,
                around: runs.filter(r => (r.metrics?.water_seconds ?? 0) <= WENT_AROUND_WATER_S).length,
                D: runs.reduce((a, r) => a + (r.metrics?.deaths ?? 0), 0),
                tokens: runs.map(r => r.tokens?.total).filter(Number.isFinite),
                tokensM: median(runs.map(r => r.tokens?.total)),
                handbacks: runs.reduce((a, r) => a + (r.metrics?.handbacks ?? 0), 0),
            };
        }
    }
    const missing = TASK_VARIANTS.filter(k => !(cells[k]?.topo && cells[k]?.vanilla));
    return { cells, expected: TASK_VARIANTS, missing, errors };
}

export function verdict(summary) {
    const keys = summary.expected.filter(k => !summary.missing.includes(k));
    const cell = k => [summary.cells[k].topo, summary.cells[k].vanilla];
    const sum = (ag, f) => keys.reduce((a, k) => a + f(summary.cells[k][ag]), 0);

    const r1Per = keys.map(k => { const [t, v] = cell(k); return { key: k, ok: t.A >= v.A - 1, topo: t.A, vanilla: v.A }; });
    const totalT = sum('topo', c => c.A);
    const totalV = sum('vanilla', c => c.A);
    const r1 = { ok: r1Per.every(p => p.ok) && totalT >= totalV, per: r1Per, totalTopo: totalT, totalVanilla: totalV };

    const dT = sum('topo', c => c.D);
    const dV = sum('vanilla', c => c.D);
    const gT = sum('topo', c => c.G);
    const gV = sum('vanilla', c => c.G);
    const topoErrors = summary.errors.filter(e => agentKey(e.agent) === 'topo');
    const r2 = {
        ok: dT <= dV && gT <= gV && topoErrors.length === 0,
        deathsTopo: dT, deathsVanilla: dV, gaveUpTopo: gT, gaveUpVanilla: gV, topoErrors: topoErrors.length,
    };

    const r3Per = keys.filter(k => BIG_LAKE.includes(k)).map(k => {
        const [t, v] = cell(k);
        return { key: k, ok: t.around >= 2, topo: t.around, n: t.runs, vanilla: v.around, nVanilla: v.runs };
    });
    const r3 = { ok: r3Per.length > 0 && r3Per.every(p => p.ok), per: r3Per, noData: r3Per.length === 0 };

    const tokT = median(keys.flatMap(k => summary.cells[k].topo.tokens));
    const tokV = median(keys.flatMap(k => summary.cells[k].vanilla.tokens));
    const r4 = { ok: tokT !== null && tokV !== null && tokT <= 2 * tokV, topo: tokT, vanilla: tokV };

    const rules = { R1: r1, R2: r2, R3: r3, R4: r4 };
    const label = Object.values(rules).every(r => r.ok) ? 'SHIP ON' : (r1.ok && r2.ok) ? 'KEEP EXPERIMENTAL' : 'WORSE THAN PLAIN';
    return { rules, verdict: label, missing: summary.missing };
}
