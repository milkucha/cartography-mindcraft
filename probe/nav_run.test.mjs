import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeNavTasks, pathLength, evaluateEnd, isWaterAt, waterSeconds, parseDeaths,
    countCommands, routeEnds, countHandbacks, selectNav, navPrompt, isNavSelection,
} from './nav_run.mjs';

const T = { x: 100, y: 64, z: 0 };
const S = (t, x, z = 0, requests = 0, y = 64) => ({ t, x, y, z, requests });

test('arrived needs 3 consecutive samples within 5 blocks', () => {
    const s = [S(1, 0), S(2, 96), S(3, 50), S(4, 97), S(5, 98)];
    assert.equal(evaluateEnd(s, T), null);
    s.push(S(6, 99));
    const r = evaluateEnd(s, T);
    assert.equal(r.end, 'arrived');
    assert.equal(r.seconds, 6);
});

test('gave_up: 120 s without movement or requests', () => {
    const s = [];
    for (let t = 0; t <= 119; t++) s.push(S(t, 10, 0, 5));
    assert.equal(evaluateEnd(s, T), null);
    s.push(S(120, 10, 0, 5));
    assert.equal(evaluateEnd(s, T).end, 'gave_up');
});

test('a model request or movement prevents gave_up', () => {
    const a = [], b = [];
    for (let t = 0; t <= 120; t++) {
        a.push(S(t, 10, 0, t >= 60 ? 6 : 5));
        b.push(S(t, t >= 60 ? 13 : 10, 0, 5));
    }
    assert.equal(evaluateEnd(a, T), null);
    assert.equal(evaluateEnd(b, T), null);
});

test('timeout at 600 s, with remaining distance', () => {
    const s = [];
    for (let t = 0; t <= 600; t++) s.push(S(t, t / 10, 0, t));
    const r = evaluateEnd(s, T);
    assert.equal(r.end, 'timeout');
    assert.equal(r.remaining, 40);
});

test('null samples are ignored', () => {
    assert.equal(evaluateEnd([null, S(1, 0)], T), null);
    assert.equal(evaluateEnd([{ t: 600, x: NaN }], T).end, 'timeout');
});

test('pathLength sums horizontal steps', () => {
    assert.equal(pathLength([S(0, 0, 0), S(1, 3, 4), S(2, 3, 14, 0, 90)]), 15);
});

const MAP = { x0: -8, z0: 0, cell: 4, water: ['0110', '0000'] };
test('isWaterAt maps cells', () => {
    assert.equal(isWaterAt(MAP, -3, 1), true);
    assert.equal(isWaterAt(MAP, 0, 3), true);
    assert.equal(isWaterAt(MAP, -7, 1), false);
    assert.equal(isWaterAt(MAP, 20, 1), null);
    assert.equal(isWaterAt(MAP, 0, -1), null);
    assert.equal(isWaterAt(MAP, 0, 100), null);
});

test('waterSeconds needs a water cell and y < 63.5', () => {
    const s = [S(0, -3, 1, 0, 62), S(1, -3, 1, 0, 64), S(2, -7, 1, 0, 62), S(3, 0, 5, 0, 63)];
    assert.equal(waterSeconds(s, MAP), 1);
});

test('parseDeaths', () => {
    assert.equal(parseDeaths('[12:00:00 INFO]: Topo has 2 [deaths]', 'Topo'), 2);
    assert.equal(parseDeaths('[12:00:00 INFO]: Topo has 2 [deaths]', 'Vanilla'), null);
});

test('command and route line parsing', () => {
    const log = [
        "parsed command: { commandName: '!goToCoordinates', args: [] }",
        "parsed command: { commandName: '!goToCoordinates', args: [] }",
        "parsed command: { commandName: '!stop', args: [] }",
        '  [route] end status=ok code=- legs=3 walked=120',
        '[route] end status=blocked code=water legs=1 walked=10',
    ].join('\n');
    assert.deepEqual(countCommands(log), { '!goToCoordinates': 2, '!stop': 1 });
    const ends = routeEnds(log);
    assert.equal(ends.length, 2);
    assert.equal(countHandbacks(ends), 1);
});

test('tasks: array or object, selection', () => {
    const arr = normalizeNavTasks({ tasks: [{ id: 'NC' }, { id: 'NL1' }] });
    const obj = normalizeNavTasks({ seed: 0, tasks: { NC: { start: 1 }, NL1: {}, NR: {} } });
    assert.deepEqual(Object.keys(arr), ['NC', 'NL1']);
    assert.equal(obj.NC.id, 'NC');
    assert.deepEqual(selectNav(obj, 'nav'), [
        { id: 'NC', variant: 'cold' }, { id: 'NL1', variant: 'cold' }, { id: 'NL1', variant: 'seen' }, { id: 'NR', variant: 'cold' },
    ]);
    assert.deepEqual(selectNav(obj, 'nl1', 'seen'), [{ id: 'NL1', variant: 'seen' }]);
    assert.equal(isNavSelection('nav', obj), true);
    assert.equal(isNavSelection('nc,nl1', obj), true);
    assert.equal(isNavSelection('all', obj), false);
    assert.equal(isNavSelection('W1', obj), false);
});

test('prompt text', () => {
    assert.match(navPrompt({ x: 1, y: 2, z: 3 }), /^Go to x=1, y=2, z=3\. Keep going/);
});
