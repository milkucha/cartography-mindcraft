import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, spread } from './long_verdict.mjs';

let n = 0;
const L = (task, agent, o = {}) => ({
    task, agent, run: ++n, kind: 'long',
    metrics: {
        arrived: o.arrived ?? true, end: o.end ?? ((o.arrived ?? true) ? 'arrived' : 'timeout'),
        seconds: o.s ?? 100, water_seconds: o.w ?? 0, deaths: o.d ?? 0, dig_commands: o.dig ?? 0,
        ascent: o.asc ?? 50, route_results: o.rr ?? [],
    },
    tokens: { total: o.tok ?? 1000 },
    back: o.back ?? { metrics: { arrived: true, end: 'arrived', seconds: o.bs ?? 100 }, tokens: { total: o.btok ?? 500 } },
});
const RV = (agent, fell) => ({ task: 'RV', agent, run: ++n, kind: 'RV', metrics: { arrived: !fell, end: fell ? 'died' : 'arrived', seconds: 50, fell }, tokens: { total: 100 } });
const M1 = (agent, arrived, m1 = {}) => ({ task: 'M1', agent, run: ++n, kind: 'M1', metrics: { arrived, end: arrived ? 'arrived' : 'timeout', seconds: 100 }, tokens: { total: 100 }, m1 });
const six = (task, agent, f) => [0, 1, 2].map(i => L(task, agent, f ? f(i) : {}));
const claim = (recs, id) => evaluate(recs).claims.find(c => c.id === id);
const status = (recs, id) => claim(recs, id).status;

test('spread is (max-min)/median', () => {
    assert.equal(spread([100, 150, 200]), 100 / 150);
    assert.equal(spread([]), null);
});

test('gets_there: supported / not shown', () => {
    const ok = LONG_TASKS_ALL(a => [L('LC', a), L('LC', a), L('LC', a)]);
    assert.equal(status(ok, 'gets_there'), 'supported');
    const bad = [...six('LC', 'Vanilla'), ...six('LC', 'Topo', i => ({ arrived: i === 0 }))];
    assert.equal(status(bad, 'gets_there'), 'not shown');
    // fewer than 11 outbound arrivals even though Topo >= Vanilla
    const few = [...six('LC', 'Vanilla', () => ({ arrived: false })), ...six('LC', 'Topo')];
    assert.equal(status(few, 'gets_there'), 'not shown');
});
function LONG_TASKS_ALL(mk) {
    return ['LC', 'LW1', 'LW2', 'MT'].flatMap(t => ['Vanilla', 'Topo'].flatMap(a => [0, 1, 2].map(() => L(t, a))));
}

test('fewer_mistakes: supported / not shown', () => {
    const ok = [...six('LC', 'Vanilla', () => ({ d: 1, dig: 4 })), ...six('LC', 'Topo', () => ({ d: 0, dig: 2 }))];
    assert.equal(status(ok, 'fewer_mistakes'), 'supported');
    const moreDig = [...six('LC', 'Vanilla', () => ({ dig: 1 })), ...six('LC', 'Topo', () => ({ dig: 2 }))];
    assert.equal(status(moreDig, 'fewer_mistakes'), 'not shown');
    const gaveUp = [...six('LC', 'Vanilla'), ...six('LC', 'Topo', i => (i === 0 ? { arrived: false, end: 'gave_up' } : {}))];
    assert.equal(status(gaveUp, 'fewer_mistakes'), 'not shown');
});

test('consistent: supported / not shown', () => {
    const tasks = ['LC', 'LW1', 'LW2', 'MT'];
    const mk = (topoSpread) => tasks.flatMap(t => [
        ...[100, 100, 200].map(s => L(t, 'Vanilla', { s })),
        ...topoSpread(t).map(s => L(t, 'Topo', { s })),
    ]);
    assert.equal(status(mk(() => [100, 100, 110]), 'consistent'), 'supported');
    // Topo wider on 2 of 4 tasks
    assert.equal(status(mk(t => (t === 'LC' || t === 'MT' ? [50, 100, 300] : [100, 100, 110])), 'consistent'), 'not shown');
});

test('token_economy: supported / not shown, counts back legs', () => {
    const ok = [...six('LC', 'Vanilla', () => ({ tok: 2000 })), ...six('LC', 'Topo', () => ({ tok: 1000 }))];
    assert.equal(status(ok, 'token_economy'), 'supported');
    const backHeavy = [...six('LC', 'Vanilla', () => ({ tok: 2000, btok: 100 })), ...six('LC', 'Topo', () => ({ tok: 1000, btok: 3000 }))];
    assert.equal(status(backHeavy, 'token_economy'), 'not shown');
    assert.equal(claim(backHeavy, 'token_economy').numbers.topo, 12000);
});

test('round_water: supported / not shown', () => {
    const mk = (tw) => ['LW1', 'LW2'].flatMap(t => [...six(t, 'Vanilla', () => ({ w: 40 })), ...six(t, 'Topo', () => ({ w: tw }))]);
    assert.equal(status(mk(20), 'round_water'), 'supported');
    assert.equal(status(mk(21), 'round_water'), 'not shown');
    // Vanilla under 10 s: claim does not apply
    const dry = ['LW1', 'LW2'].flatMap(t => [...six(t, 'Vanilla', () => ({ w: 5 })), ...six(t, 'Topo', () => ({ w: 0 }))]);
    assert.equal(status(dry, 'round_water'), 'not shown');
});

test('low_road: supported / not shown, from the seen variant only', () => {
    const seen = recs => recs.map(r => ({ ...r, variant: 'seen' }));
    const mk = ta => seen([...six('MT', 'Vanilla', () => ({ asc: 100 })), ...six('MT', 'Topo', () => ({ asc: ta }))]);
    assert.equal(status(mk(60), 'low_road'), 'supported');
    assert.equal(status(mk(61), 'low_road'), 'not shown');
    // cold MT runs never decide the low-road claim
    const cold = [...six('MT', 'Vanilla', () => ({ asc: 100 })), ...six('MT', 'Topo', () => ({ asc: 10 }))];
    assert.equal(status(cold, 'low_road'), 'not shown');
});

test('seen-variant runs stay out of the cold claims and get their own row', () => {
    const cold = six('LC', 'Topo', () => ({}));
    const seen = six('MT', 'Topo', () => ({})).map(r => ({ ...r, variant: 'seen' }));
    const res = evaluate([...cold, ...seen]);
    assert.ok(res.cells['MT-seen']?.Topo);
    assert.equal(res.cells.MT, undefined);
});

test('ravine: supported / not shown (also when neither falls)', () => {
    const mk = (tf, vf) => [
        ...[0, 1, 2].map(i => RV('Topo', i < tf)), ...[0, 1, 2].map(i => RV('Vanilla', i < vf)),
    ];
    assert.equal(status(mk(0, 2), 'ravine'), 'supported');
    assert.equal(status(mk(2, 2), 'ravine'), 'not shown');
    assert.equal(status(mk(0, 0), 'ravine'), 'not shown');
});

test('uses_seen: supported / not shown', () => {
    const ok = [...six('LC', 'Topo', () => ({ s: 100, bs: 105 }))];
    assert.equal(status(ok, 'uses_seen'), 'supported');
    const slow = [...six('LC', 'Topo', () => ({ s: 100, bs: 120 }))];
    assert.equal(status(slow, 'uses_seen'), 'not shown');
    const fewerBack = [...six('LC', 'Topo', i => ({ s: 100, back: i === 0 ? { metrics: { arrived: false, end: 'timeout' } } : undefined }))];
    assert.equal(status(fewerBack, 'uses_seen'), 'not shown');
});

test('remembers: supported / not shown', () => {
    const mk = (ta, va) => [
        ...[0, 1, 2].map(i => M1('Topo', i < ta)), ...[0, 1, 2].map(i => M1('Vanilla', i < va)),
    ];
    assert.equal(status(mk(2, 1), 'remembers'), 'supported');
    assert.equal(status(mk(2, 2), 'remembers'), 'not shown');
    assert.equal(status(mk(1, 0), 'remembers'), 'not shown');
});

test('M1 breakdown splits by saved_place / stated_coords / used_saved_place', () => {
    const recs = [
        M1('Vanilla', false, { saved_place: null, stated_coords: false, used_saved_place: false }),
        M1('Vanilla', true, { saved_place: { name: 'lake' }, stated_coords: true, used_saved_place: true }),
        M1('Topo', true, { saved_place: null, stated_coords: false, used_saved_place: false }),
    ];
    const { m1 } = evaluate(recs);
    assert.deepEqual(m1.Vanilla.saved_place, { n: 1, arrived: 1 });
    assert.deepEqual(m1.Vanilla.no_saved_place, { n: 1, arrived: 0 });
    assert.deepEqual(m1.Vanilla.used_saved_place, { n: 1, arrived: 1 });
    assert.deepEqual(m1.Topo.no_saved_place, { n: 1, arrived: 1 });
});

test('not_run back leg is not scored but is listed; error records are skipped', () => {
    const recs = [
        L('LC', 'Topo', { arrived: false, end: 'gave_up', rr: ['a', 'b', 'c', 'd'], back: { metrics: { end: 'not_run' } } }),
        { task: 'LC', agent: 'Topo', run: 9, kind: 'long', error: 'boom' },
    ];
    const res = evaluate(recs);
    assert.equal(res.cells.LC.Topo.runs, 1);
    assert.equal(res.cells.LC.Topo.backRuns, 0);
    assert.equal(res.errors.length, 1);
    assert.equal(res.cells.LC.Topo.gaveUp, 1);
    const ends = res.nonArrivals.map(x => `${x.leg}:${x.end}`);
    assert.deepEqual(ends, ['out:gave_up', 'back:not_run']);
    assert.deepEqual(res.nonArrivals[0].routeTail, ['b', 'c', 'd']);
});

// ---- rates (what the report prints) ----
import { wilson, difference, rates, loadDirs } from './long_verdict.mjs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const near = (a, b, eps = 0.005) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test('wilson: known 95% intervals', () => {
    const w = wilson(3, 3);
    near(w.p, 1); near(w.lo, 0.4385); near(w.hi, 1);
    const h = wilson(5, 10);
    near(h.lo, 0.2366); near(h.hi, 0.7634);
    assert.equal(wilson(0, 0).p, null);
});

test('difference: Newcombe hybrid interval', () => {
    const d = difference(wilson(3, 3), wilson(0, 3));
    near(d.d, 1); near(d.lo, 0.2077); near(d.hi, 1);
    assert.equal(difference(wilson(1, 2), wilson(0, 0)).d, null);
});

test('rates: per task, overall without M1, at-least-as-good count, back legs, tokens per arrival', () => {
    const recs = [
        ...six('LC', 'Topo'), ...six('LC', 'Vanilla', () => ({ arrived: false, back: { metrics: { end: 'not_run' } } })),
        ...six('LW1', 'Topo', i => ({ arrived: i < 2, w: i === 0 ? 0 : 3 })), ...six('LW1', 'Vanilla', i => ({ arrived: i === 0, w: 20 })),
        M1('Topo', false), M1('Vanilla', true),
    ];
    const r = rates(recs);
    assert.deepEqual(r.tasks, ['LC', 'LW1']);
    assert.equal(r.perTask.LC.Topo.arrival.k, 3);
    assert.equal(r.perTask.LC.Vanilla.arrival.k, 0);
    assert.equal(r.overall.Topo.arrival.n, 6, 'M1 not counted');
    assert.equal(r.overall.Topo.arrival.k, 5);
    assert.equal(r.overall.Vanilla.arrival.k, 1);
    assert.deepEqual(r.atLeast, { n: 2, of: 2 });
    // back legs: only after an outbound arrival (not_run is not counted)
    assert.equal(r.perTask.LC.Vanilla.back.n, 0);
    // dry crossings among arrivals: LW1 Topo arrived twice, once dry
    assert.equal(r.dry.LW1.Topo.k, 1);
    assert.equal(r.dry.LW1.Topo.n, 2);
    // tokens per arrival: LC Topo 3 x (1000 out + 500 back) over 6 arrived legs
    assert.equal(r.perTask.LC.Topo.tokensPerArrival, 750);
});

test('rates: RV falls and approaches; unstuck and resume events', () => {
    const rv = (agent, fell, reached) => ({ ...RV(agent, fell), metrics: { arrived: !fell, end: fell ? 'died' : 'arrived', seconds: 50, fell, reached_ravine: reached },
        events: [[1, 'unstuck', "I'm stuck!"], [2, 'resume', 'resuming the trip to (1,2)'], [3, 'resume', 'resume 1/2 registered at (1,2)']] });
    const r = rates([rv('Topo', false, false), rv('Topo', false, false), rv('Vanilla', true, true), rv('Vanilla', false, true)]);
    assert.equal(r.ravine.Topo.falls.k, 0);
    assert.equal(r.ravine.Vanilla.falls.k, 1);
    assert.equal(r.ravine.Vanilla.approached.k, 2);
    assert.equal(r.overall.Topo.unstuck, 2);
    assert.equal(r.overall.Topo.resumed, 2, 'one per "resuming" line');
});

test('loadDirs pools several batches and tags each record', () => {
    const a = mkdtempSync(path.join(tmpdir(), 'lv-a-')), b = mkdtempSync(path.join(tmpdir(), 'lv-b-'));
    writeFileSync(path.join(a, 'LC-cold-Topo-1.json'), JSON.stringify(L('LC', 'Topo')));
    writeFileSync(path.join(b, 'LC-cold-Topo-1.json'), JSON.stringify(L('LC', 'Topo', { arrived: false })));
    const recs = loadDirs([a, b]);
    assert.equal(recs.length, 2);
    assert.deepEqual(recs.map(r => r.batch).sort(), [path.basename(a), path.basename(b)].sort());
    const r = rates(recs);
    assert.equal(r.perTask.LC.Topo.arrival.n, 2);
    assert.equal(r.perTask.LC.Topo.arrival.k, 1);
    assert.equal(r.batches.length, 2);
});

// ---- ended close; near-target restarts ----
import { nearTargetRestarts, legTargets } from './long_verdict.mjs';

test('nearTargetRestarts: only a go-to re-issued after an interruption, 5 to 96 blocks from the target', () => {
    const T = { x: 0, z: 0 };
    const go = (t, x) => [t, 'command', '!goToCoordinates(0, 64, 0, 1)', x, 64, 0];
    assert.equal(nearTargetRestarts([go(1, 1000), [5, 'unstuck', "I'm stuck!", 40, 64, 0], go(6, 40)], T), 1);
    assert.equal(nearTargetRestarts([go(1, 1000), go(6, 40)], T), 0, 'no interruption before it');
    assert.equal(nearTargetRestarts([go(1, 1000), [5, 'handback', 'blocked', 2, 64, 0], go(6, 2)], T), 0, 'already arrived: a final touch');
    assert.equal(nearTargetRestarts([go(1, 1000), [5, 'unstuck', '', 300, 64, 0], go(6, 300)], T), 0, 'far from the target');
    assert.equal(nearTargetRestarts([[5, 'unstuck', '', 40, 64, 0], go(6, 40)], T), 0, 'the first go-to never counts');
});

test('rates: ended within 50 blocks and restart arrivals, with targets from long_tasks', () => {
    const targets = legTargets({ tasks: [{ id: 'LC', start: { x: 0, y: 64, z: 0 }, target: { x: 1000, y: 64, z: 0 } }] });
    assert.deepEqual(targets['LC-seen'], targets.LC);
    const rec = (arrived, remaining, events = []) => ({ ...L('LC', 'Topo', { arrived }), events, metrics: { ...L('LC', 'Topo', { arrived }).metrics, remaining } });
    const restarted = [[1, 'command', '!goToCoordinates(1000, 64, 0, 1)', 0, 64, 0], [9, 'unstuck', '', 960, 64, 0], [10, 'command', '!goToCoordinates(1000, 64, 0, 1)', 960, 64, 0]];
    const r = rates([rec(true, 1, restarted), rec(false, 40), rec(false, 300)], { targets });
    assert.equal(r.perTask.LC.Topo.close.k, 2);
    assert.equal(r.perTask.LC.Topo.restarts, 1);
    assert.equal(r.perTask.LC.Topo.restartArrivals.k, 1);
});
