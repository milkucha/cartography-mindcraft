import test from 'node:test';
import assert from 'node:assert/strict';
import { summarise, verdict } from './nav_verdict.mjs';

let n = 0;
const rec = (key, agent, o = {}) => {
    const cut = key.indexOf('-');
    const arrived = o.arrived ?? true;
    return {
        task: key.slice(0, cut), variant: key.slice(cut + 1), agent, run: ++n,
        metrics: {
            arrived, end: o.end ?? (arrived ? 'arrived' : 'timeout'),
            seconds: o.s ?? 100, path_length: 200, water_seconds: o.w ?? 0, deaths: o.d ?? 0,
        },
        tokens: { total: o.tok ?? 1000 },
        ...(o.error ? { error: o.error } : {}),
    };
};
const three = (key, agent, o = {}) => [0, 1, 2].map(i => rec(key, agent, typeof o === 'function' ? o(i) : o));
const KEYS = ['NC-cold', 'NR-cold', 'NL1-cold', 'NL1-seen', 'NL2-cold', 'NL2-seen'];
const all = (agent, o) => KEYS.flatMap(k => three(k, agent, typeof o === 'function' ? o(k) : o));
const run = recs => verdict(summarise(recs));
const big = k => k.startsWith('NL2');
// Vanilla swims the big lake; Topo goes around it.
const vanSwims = k => (big(k) ? { w: 40 } : {});
const topoAround = k => (big(k) ? { w: 0 } : {});

test('SHIP ON', () => {
    const v = run([...all('Vanilla', vanSwims), ...all('Topo', topoAround)]);
    assert.equal(v.verdict, 'SHIP ON');
    assert.ok(Object.values(v.rules).every(r => r.ok));
});

test('KEEP EXPERIMENTAL when R3 fails', () => {
    const v = run([...all('Vanilla', vanSwims), ...all('Topo', vanSwims)]);
    assert.equal(v.rules.R3.ok, false);
    assert.equal(v.verdict, 'KEEP EXPERIMENTAL');
});

test('KEEP EXPERIMENTAL when R4 fails', () => {
    const v = run([...all('Vanilla', k => ({ ...vanSwims(k), tok: 1000 })), ...all('Topo', k => ({ ...topoAround(k), tok: 2500 }))]);
    assert.equal(v.rules.R4.ok, false);
    assert.equal(v.verdict, 'KEEP EXPERIMENTAL');
});

test('WORSE THAN PLAIN when R1 fails (arrival gap)', () => {
    const v = run([...all('Vanilla', vanSwims), ...all('Topo', k => (k === 'NR-cold' ? { arrived: false } : topoAround(k)))]);
    assert.equal(v.rules.R1.ok, false);
    assert.equal(v.verdict, 'WORSE THAN PLAIN');
});

test('R2 fails on gave-ups alone', () => {
    const v = run([...all('Vanilla', vanSwims), ...all('Topo', k => ({ ...topoAround(k), ...(k === 'NC-cold' ? { end: 'gave_up' } : {}) }))]);
    assert.equal(v.rules.R1.ok, true);
    assert.equal(v.rules.R2.deathsTopo, 0);
    assert.equal(v.rules.R2.gaveUpTopo, 3);
    assert.equal(v.rules.R2.ok, false);
    assert.equal(v.verdict, 'WORSE THAN PLAIN');
});

test('R2 fails on deaths and on Topo error records', () => {
    assert.equal(run([...all('Vanilla', vanSwims), ...all('Topo', k => ({ ...topoAround(k), d: 1 }))]).rules.R2.ok, false);
    const withError = [...all('Vanilla', vanSwims), ...all('Topo', topoAround), rec('NC-cold', 'Topo', { error: 'boom' })];
    assert.equal(run(withError).rules.R2.ok, false);
});

test('R3 needs 2 of 3 around in every big-lake variant; Vanilla reported', () => {
    const topo = (cold, seen) => KEYS.flatMap(k => (big(k)
        ? [0, 1, 2].map(i => rec(k, 'Topo', { w: i < (k === 'NL2-cold' ? cold : seen) ? 0 : 40 }))
        : three(k, 'Topo', {})));
    const pass = run([...all('Vanilla', vanSwims), ...topo(2, 3)]);
    assert.equal(pass.rules.R3.ok, true);
    assert.deepEqual(pass.rules.R3.per.map(p => [p.key, p.topo, p.vanilla]), [['NL2-cold', 2, 0], ['NL2-seen', 3, 0]]);
    assert.equal(run([...all('Vanilla', vanSwims), ...topo(2, 1)]).rules.R3.ok, false);
});

test('R3 with no big-lake data is not passed', () => {
    const keys = ['NC-cold', 'NR-cold', 'NL1-cold', 'NL1-seen'];
    const v = run(keys.flatMap(k => [...three(k, 'Vanilla', {}), ...three(k, 'Topo', {})]));
    assert.equal(v.rules.R3.noData, true);
    assert.equal(v.rules.R3.ok, false);
    assert.equal(v.verdict, 'KEEP EXPERIMENTAL');
});

test('missing task-variant is skipped and listed', () => {
    const s = summarise([...three('NL1-cold', 'Vanilla', {}), ...three('NL1-cold', 'Topo', {}), ...three('NC-cold', 'Topo', {})]);
    assert.ok(s.missing.includes('NC-cold'));
    assert.ok(s.missing.includes('NR-cold'));
    const v = verdict(s);
    assert.deepEqual(v.rules.R1.per.map(p => p.key), ['NL1-cold']);
    assert.deepEqual(v.missing, s.missing);
});
