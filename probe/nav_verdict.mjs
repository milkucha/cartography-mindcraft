/**
 * Navigation retest verdict (reported only, nothing is changed because of it).
 *
 *   summarise(records) -> { cells, expected, missing, errors }
 *   verdict(summary)   -> { rules, verdict, wins, missing }
 */
export const TASK_VARIANTS = ['NC-cold', 'NR-cold', 'NL1-cold', 'NL1-seen', 'NL2-cold', 'NL2-seen'];

export const median = values => {
    const list = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (list.length === 0) return null;
    const mid = Math.floor(list.length / 2);
    return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
};

export const keyOf = r => (r.variant && !String(r.task).endsWith(`-${r.variant}`) ? `${r.task}-${r.variant}` : String(r.task));
const isLake = key => key.startsWith('NL');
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

export function wins(t, v) {
    if (t.A > v.A) return 'more arrivals';
    if (t.A === v.A && t.A >= 2 && t.Tm !== null && v.Tm !== null) {
        if (t.Tm <= 0.8 * v.Tm) return 'faster (<= 0.8x)';
        if (v.Wm >= 10 && t.Wm <= 0.5 * v.Wm && t.Tm <= 1.25 * v.Tm) return 'less water time';
    }
    return null;
}

export function verdict(summary) {
    const keys = summary.expected.filter(k => !summary.missing.includes(k));
    const cell = k => [summary.cells[k].topo, summary.cells[k].vanilla];
    const sum = (ag, f) => keys.reduce((a, k) => a + f(summary.cells[k][ag]), 0);

    const r1Per = keys.map(k => { const [t, v] = cell(k); return { key: k, ok: t.A >= v.A - 1, topo: t.A, vanilla: v.A }; });
    const totalT = sum('topo', c => c.A);
    const totalV = sum('vanilla', c => c.A);
    const r1 = { ok: r1Per.every(p => p.ok) && totalT >= totalV, per: r1Per, totalTopo: totalT, totalVanilla: totalV };

    const r2Per = keys.filter(k => { const [t, v] = cell(k); return t.A === 3 && v.A === 3; })
        .map(k => { const [t, v] = cell(k); return { key: k, ok: t.Tm <= 1.25 * v.Tm, topo: t.Tm, vanilla: v.Tm }; });
    const r2 = { ok: r2Per.every(p => p.ok), per: r2Per };

    const dT = sum('topo', c => c.D);
    const dV = sum('vanilla', c => c.D);
    const topoErrors = summary.errors.filter(e => agentKey(e.agent) === 'topo');
    const r3 = { ok: dT <= dV && topoErrors.length === 0, deathsTopo: dT, deathsVanilla: dV, topoErrors: topoErrors.length };

    const winList = keys.filter(isLake)
        .map(k => { const [t, v] = cell(k); return { key: k, reason: wins(t, v) }; })
        .filter(w => w.reason);
    const r4 = { ok: winList.length >= 2, wins: winList };

    const tokT = median(keys.flatMap(k => summary.cells[k].topo.tokens));
    const tokV = median(keys.flatMap(k => summary.cells[k].vanilla.tokens));
    const r5 = { ok: tokT !== null && tokV !== null && tokT <= 2 * tokV, topo: tokT, vanilla: tokV };

    const rules = { R1: r1, R2: r2, R3: r3, R4: r4, R5: r5 };
    const all = Object.values(rules).every(r => r.ok);
    const label = all ? 'SHIP ON' : (r1.ok && r3.ok) ? 'KEEP EXPERIMENTAL' : 'WORSE THAN PLAIN';
    return { rules, verdict: label, wins: winList, missing: summary.missing };
}
