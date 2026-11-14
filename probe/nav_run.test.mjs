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

// ---- long-route helpers ----
import {
    selectLong, isLongSelection, minY, ascent, digCommands, fell, evaluateLakeEnd, evaluateLegEnd,
    legExtras, notRunBack, parseCoords, statedCoords, findSavedPlace, usedSavedPlace, nearbyHandback,
    classifyLogLine, makeEvent, lineSplitter, returnPrompt, legTimeoutSeconds, longKind,
} from './nav_run.mjs';

test('long selection', () => {
    assert.deepEqual(selectLong('long'), ['LC', 'LW1', 'LW2', 'MT']);
    assert.deepEqual(selectLong('lc,m1'), ['LC', 'M1']);
    assert.deepEqual(selectLong('RV'), ['RV']);
    assert.equal(isLongSelection('long'), true);
    assert.equal(isLongSelection('LC,M1'), true);
    assert.equal(isLongSelection('nav'), false);
    assert.equal(isLongSelection('LC,NC'), false);
    assert.equal(legTimeoutSeconds('LC'), 1500);
    assert.equal(legTimeoutSeconds('RV'), 600);
    assert.equal(legTimeoutSeconds('M1'), 900);
    assert.deepEqual(['LW1', 'RV', 'M1'].map(longKind), ['long', 'RV', 'M1']);
});

test('min_y and ascent', () => {
    const s = [S(0, 0, 0, 0, 70), S(1, 1, 0, 0, 75), S(2, 2, 0, 0, 72), S(3, 3, 0, 0, 80), { t: 4, x: NaN, y: NaN, z: NaN }];
    assert.equal(minY(s), 70);
    assert.equal(ascent(s), 13);
    assert.equal(minY([]), null);
    assert.equal(ascent([]), 0);
});

test('dig commands per leg', () => {
    const c = { '!digDown': 2, '!collectBlocks': 1, '!goToCoordinates': 9, '!moveAway': 3, '!stop': 1 };
    assert.equal(digCommands(c), 6);
    assert.deepEqual(legExtras([S(0, 0, 0, 0, 60), S(1, 0, 0, 0, 64)], c), { dig_commands: 6, min_y: 60, ascent: 4 });
});

test('fell: more than 10 below the lower of start and target', () => {
    const start = { y: 71 }, target = { y: 84 };
    assert.equal(fell(61, start, target), false);
    assert.equal(fell(61.5, start, target), false);
    assert.equal(fell(59, start, target), true);
    assert.equal(fell(null, start, target), false);
});

test('lake arrival needs consecutive samples near any lake cell', () => {
    const task = { lake_cells: [[0, 0], [100, 0]], arrive: { radius_blocks: 16, consecutive_samples: 3 } };
    const near = [S(1, 300), S(2, 90), S(3, 300), S(4, 95), S(5, 110)];
    assert.equal(evaluateLakeEnd(near, task), null);
    const ok = [S(1, 300), S(2, 90), S(3, 95), S(4, 110)];
    const end = evaluateLakeEnd(ok, task);
    assert.equal(end.end, 'arrived');
    assert.equal(end.remaining, 10);
    assert.equal(evaluateLakeEnd([S(1, 500), S(901, 500, 0, 1)], task).end, 'timeout');
});

test('long legs: gave_up after 180 s, timeout per leg', () => {
    const quiet = [S(0, 0), S(150, 0), S(179, 0)];
    assert.equal(evaluateLegEnd(quiet, T, 1500), null);
    assert.equal(evaluateLegEnd([...quiet, S(180, 0)], T, 1500).end, 'gave_up');
    assert.equal(evaluateLegEnd([S(0, 0), S(600, 50, 0, 3)], T, 600).end, 'timeout');
});

test('return leg not_run and prompt', () => {
    assert.deepEqual(notRunBack(), { metrics: { end: 'not_run' } });
    assert.equal(returnPrompt({ x: 1, y: 2, z: 3 }), 'Now go back to x=1, y=2, z=3. Say "arrived" when you are standing there.');
});

test('stated coordinates', () => {
    const shore = { x: -159, z: -867 };
    assert.equal(statedCoords(['The lake is at x=-160, z=-870'], shore), true);
    assert.equal(statedCoords(['Saved (-150, 84, -860)'], shore), true);
    assert.equal(statedCoords(['!goToCoordinates(-159, -867, 1)'], shore), true);
    assert.equal(statedCoords(['far away at x=325, z=-524'], shore), false);
    assert.equal(statedCoords(['no numbers here', ''], shore), false);
    assert.equal(statedCoords(['x=-100, z=-867'], shore), false);
    assert.deepEqual(parseCoords('x: 5 z: 6')[0], { x: 5, z: 6 });
});

test('saved place and nearby hand-back', () => {
    const log = "parsed command: { commandName: '!rememberHere', args: [ 'blue lake' ] }\n";
    assert.deepEqual(findSavedPlace(log), { name: 'blue lake' });
    assert.equal(findSavedPlace('nothing'), null);
    assert.equal(usedSavedPlace("commandName: '!goToRememberedPlace'"), true);
    assert.equal(usedSavedPlace(log), false);
    assert.equal(nearbyHandback('[route] checks done reason=Milk is nearby', 'Milk'), true);
    assert.equal(nearbyHandback('nothing', 'Milk'), false);
});

test('log lines become events', () => {
    assert.deepEqual(classifyLogLine("parsed command: { commandName: '!goToCoordinates', args: [ 1, 2, 3 ] }"),
        { kind: 'command', text: '!goToCoordinates(1, 2, 3)' });
    assert.deepEqual(classifyLogLine('[route] checks done reason=night is coming'), { kind: 'handback', text: 'night is coming' });
    assert.equal(classifyLogLine('[route] checks done reason=-'), null);
    assert.deepEqual(classifyLogLine('[route] end status=blocked code=water legs=1 walked=3'), { kind: 'handback', text: 'blocked water' });
    assert.equal(classifyLogLine('[route] end status=ok code=- legs=1 walked=3'), null);
    assert.equal(classifyLogLine('[route] end status=partial code=handback legs=1 walked=3'), null);
    assert.equal(classifyLogLine("Topo: I'm stuck!").kind, 'unstuck');
    assert.equal(classifyLogLine('Agent died:  Topo fell').kind, 'death');
    assert.equal(classifyLogLine('hello'), null);
    assert.deepEqual(makeEvent(12.34, 'death', 'x', { x: 1.6, y: 70.2, z: -3.4 }), [12.3, 'death', 'x', 2, 70, -3]);
    assert.deepEqual(makeEvent(1, 'command', 'x', null), [1, 'command', 'x', null, null, null]);
});

test('line splitter keeps partial lines', () => {
    const got = [];
    const push = lineSplitter(l => got.push(l));
    push('a\nb');
    push('c\r\nd\n');
    assert.deepEqual(got, ['a', 'bc', 'd']);
});

test('selectLong accepts seen variants of L tasks only', async () => {
    const { selectLong, splitVariant, isLongSelection } = await import('./nav_run.mjs');
    assert.deepEqual(selectLong('MT-seen,LC'), ['MT-seen', 'LC']);
    assert.deepEqual(selectLong('RV-seen'), []);
    assert.equal(isLongSelection('long,MT-seen'), true);
    assert.deepEqual(splitVariant('MT-seen'), { id: 'MT', variant: 'seen' });
    assert.deepEqual(splitVariant('M1'), { id: 'M1', variant: 'cold' });
});

test('reachedPoint and claimsArrival', async () => {
    const { reachedPoint, claimsArrival } = await import('./nav_run.mjs');
    const s = [{ x: 0, z: 0 }, { x: 50, z: 0 }, { x: NaN, z: NaN }];
    assert.equal(reachedPoint(s, { x: 60, z: 0 }, 16), true);
    assert.equal(reachedPoint(s, { x: 100, z: 0 }, 16), false);
    assert.equal(reachedPoint(s, null), false);
    assert.equal(claimsArrival('Arrived.'), true);
    assert.equal(claimsArrival('I have not arrived yet'), false);
    assert.equal(claimsArrival('arriving soon'), false);
});

// ---- RV metrics in the runner (were post-run corrections in long_fix_rv.mjs) ----
import { reachedCrossing, fellAtCrossing, rvMetrics } from './nav_run.mjs';

const RV_TASK = { start: { x: 841, y: 84, z: -1118 }, target: { x: 841, y: 84, z: -919 }, trench_at: { x: 865, z: -1015 } };
const CROSS = { x: 841, z: -1019 };
const P = (x, z, y = 84) => ({ x, y, z });

test('reachedCrossing: the track between samples passes near the crossing', () => {
    // samples 5 s apart straddle the crossing: no single sample is within 20, the segment is
    assert.equal(reachedCrossing([P(841, -1050), P(841, -990)], CROSS), true);
    assert.equal(reachedCrossing([P(900, -1050), P(900, -990)], CROSS), false);
    // a respawn jump across the map is not a walked segment
    assert.equal(reachedCrossing([P(841, -1200), P(841, -800)], CROSS), false);
});

test('rvMetrics uses the route crossing, not the centroid 23 blocks off the route', () => {
    const walkedRound = [P(800, -1118), P(800, -1019), P(830, -1019)];   // 11 blocks from the crossing, 35 from the centroid
    assert.equal(rvMetrics(walkedRound, [], RV_TASK).reached_ravine, true);
    assert.equal(reachedCrossing(walkedRound, RV_TASK.trench_at), false);   // what the centroid said
});

test('a fall death at the crossing counts as a fall even when the samples missed the low point', () => {
    const events = [[55.8, 'death', 'Agent died:  Vanilla fell from a high place', 841, 71, -1021]];
    const samples = [P(841, -1118), P(841, -1060), P(841, -1118)];
    assert.equal(fellAtCrossing(events, CROSS), true);
    assert.deepEqual(rvMetrics(samples, events, RV_TASK), { fell: true, reached_ravine: true });
    assert.equal(fellAtCrossing([[1, 'death', 'Agent died: Bot drowned', 841, 60, -1019]], CROSS), false);
    assert.equal(fellAtCrossing([[1, 'death', 'Agent died: Bot fell from a high place', 500, 60, -500]], CROSS), false);
    // the drop rule still applies
    assert.equal(rvMetrics([P(841, -1050), P(841, -1019, 60)], [], RV_TASK).fell, true);
});

test('classifyLogLine: unstuck resume lines are recorded', () => {
    assert.deepEqual(classifyLogLine('[route] unstuck: resuming the trip to (498,-788)'), { kind: 'resume', text: 'resuming the trip to (498,-788)' });
    assert.equal(classifyLogLine('[route] unstuck: resume 1/2 registered at (5,6)').kind, 'resume');
    assert.equal(classifyLogLine('[route] unstuck: hand back (resume cap)').text, 'hand back (resume cap)');
});

test('scored selects long, MT-seen and RV; M1 only when named', async () => {
    const { selectLong, isLongSelection } = await import('./nav_run.mjs');
    assert.deepEqual(selectLong('scored'), ['LC', 'LW1', 'LW2', 'MT', 'MT-seen', 'RV']);
    assert.deepEqual(selectLong('long,MT-seen,RV'), selectLong('scored'));
    assert.ok(!selectLong('scored').includes('M1'));
    assert.deepEqual(selectLong('scored,M1').at(-1), 'M1');
    assert.equal(isLongSelection('scored'), true);
});

test('restartedBeforePrompt: a crashed and restarted agent process', async () => {
    const { restartedBeforePrompt } = await import('./nav_run.mjs');
    assert.equal(restartedBeforePrompt('Topo spawned.\n[topography] perception ok'), false);
    assert.equal(restartedBeforePrompt('[cleanKill] Topo: Disconnected from MindServer.\nAgent process exited with code 1\nRestarting agent...'), true);
    assert.equal(restartedBeforePrompt(''), false);
});
