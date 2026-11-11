import test from 'node:test';
import assert from 'node:assert/strict';
import { summarise, verdict } from './nav_verdict.mjs';

let n = 0;
const rec = (key, agent, o = {}) => {
    const cut = key.indexOf('-');
    return {
        task: key.slice(0, cut), variant: key.slice(cut + 1), agent, run: ++n,
        metrics: {
            arrived: o.arrived ?? true, end: o.arrived === false ? 'timeout' : 'arrived',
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

test('SHIP ON', () => {
    const v = run([...all('Vanilla', { s: 100 }), ...all('Topo', k => ({ s: k.startsWith('NL1') ? 60 : 100 }))]);
    assert.equal(v.verdict, 'SHIP ON');
    assert.equal(v.wins.length, 2);
});

test('KEEP EXPERIMENTAL when R4 fails', () => {
    const v = run([...all('Vanilla', { s: 100 }), ...all('Topo', { s: 100 })]);
    assert.equal(v.verdict, 'KEEP EXPERIMENTAL');
    assert.equal(v.rules.R4.ok, false);
});

test('WORSE THAN PLAIN when Topo dies more', () => {
    const v = run([...all('Vanilla', { s: 100 }), ...all('Topo', { s: 60, d: 1 })]);
    assert.equal(v.verdict, 'WORSE THAN PLAIN');
    assert.equal(v.rules.R3.ok, false);
});

test('Topo error record fails R3; arrival gap fails R1', () => {
    const withError = [...all('Vanilla', {}), ...all('Topo', {}), rec('NC-cold', 'Topo', { error: 'boom' })];
    assert.equal(run(withError).rules.R3.ok, false);
    const v = run([...all('Vanilla', {}), ...all('Topo', k => (k === 'NR-cold' ? { arrived: false } : {}))]);
    assert.equal(v.rules.R1.ok, false);
    assert.equal(v.verdict, 'WORSE THAN PLAIN');
});

test('R2 and R5', () => {
    const slow = run([...all('Vanilla', { s: 100 }), ...all('Topo', k => ({ s: k === 'NC-cold' ? 130 : 100 }))]);
    assert.equal(slow.rules.R2.ok, false);
    const costly = run([...all('Vanilla', { tok: 1000 }), ...all('Topo', { tok: 2500 })]);
    assert.equal(costly.rules.R5.ok, false);
    assert.equal(costly.verdict, 'KEEP EXPERIMENTAL');
});

test('win clause: more arrivals', () => {
    const v = run([...three('NL1-cold', 'Vanilla', {}).map((r, i) => (i ? { ...r, metrics: { ...r.metrics, arrived: false } } : r)), ...three('NL1-cold', 'Topo', {})]);
    assert.deepEqual(v.wins.map(w => w.reason), ['more arrivals']);
});

test('win clause: faster at equal arrivals of at least 2', () => {
    assert.equal(run([...three('NL1-cold', 'Vanilla', { s: 100 }), ...three('NL1-cold', 'Topo', { s: 80 })]).wins.length, 1);
    assert.equal(run([...three('NL1-cold', 'Vanilla', { s: 100 }), ...three('NL1-cold', 'Topo', { s: 81 })]).wins.length, 0);
});

test('win clause: less water time', () => {
    assert.equal(run([...three('NL2-seen', 'Vanilla', { s: 100, w: 20 }), ...three('NL2-seen', 'Topo', { s: 110, w: 10 })]).wins.length, 1);
    assert.equal(run([...three('NL2-seen', 'Vanilla', { s: 100, w: 9 }), ...three('NL2-seen', 'Topo', { s: 110, w: 1 })]).wins.length, 0);
    assert.equal(run([...three('NL2-seen', 'Vanilla', { s: 100, w: 20 }), ...three('NL2-seen', 'Topo', { s: 130, w: 5 })]).wins.length, 0);
});

test('missing task-variant is skipped and listed', () => {
    const s = summarise([...three('NL1-cold', 'Vanilla', {}), ...three('NL1-cold', 'Topo', {}), ...three('NC-cold', 'Topo', {})]);
    assert.ok(s.missing.includes('NC-cold'));
    assert.ok(s.missing.includes('NR-cold'));
    assert.deepEqual(verdict(s).rules.R1.per.map(p => p.key), ['NL1-cold']);
});
