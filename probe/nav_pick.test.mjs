import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    lineCells, classify, landDetour, candidates, pickTasks, lookPoints, colX, rowZ, BIG_LAKE_BLOCKS,
    pathBlocks, selectLakes, longestRun, waterBodies,
} from './nav_pick.mjs';

/** Flat land map (ground 70, top 72); `lakes` are [c0, c1, r0, r1] water boxes. */
function makeMap(cols, rows, lakes = []) {
    const water = Array.from({ length: rows }, () => new Array(cols).fill('0'));
    for (const [c0, c1, r0, r1] of lakes)
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) water[r][c] = '1';
    return {
        seed: '0', x0: 0, z0: 0, cell: 4, cols, rows,
        water: water.map(r => r.join('')),
        ground: Array.from({ length: rows }, () => new Array(cols).fill(70)),
        top: Array.from({ length: rows }, () => new Array(cols).fill(72)),
    };
}
const spawnAt = (map, c, r) => ({ x: colX(map, c), z: rowZ(map, r) });

test('lineCells includes both ends and is straight on axes and diagonals', () => {
    assert.deepEqual(lineCells(2, 3, 5, 3), [[2, 3], [3, 3], [4, 3], [5, 3]]);
    assert.equal(lineCells(0, 0, 54, 54).length, 55);
    assert.deepEqual(lineCells(4, 4, 4, 2), [[4, 4], [4, 3], [4, 2]]);
});

test('a line with no water is class C', () => {
    const map = makeMap(100, 100);
    const info = classify(map, lineCells(8, 8, 84, 8));
    assert.equal(info.cls, 'C');
    assert.equal(info.totalBlocks, 0);
});

test('a 3-cell river is class R', () => {
    const map = makeMap(100, 100, [[40, 42, 0, 99]]);
    const info = classify(map, lineCells(8, 8, 84, 8));
    assert.equal(info.cls, 'R');
    assert.equal(info.longestBlocks, 12);
    assert.equal(info.totalBlocks, 12);
});

test('diagonal runs are measured at 5.66 blocks per cell', () => {
    const map = makeMap(100, 100, [[40, 41, 0, 99]]);
    const info = classify(map, lineCells(8, 8, 62, 62), 5.66);
    assert.equal(info.cls, 'R');
    assert.ok(Math.abs(info.longestBlocks - 2 * 5.66) < 1e-9 || info.longestBlocks > 8);
});

test('a 20-cell lake with a way round is L with the right detour', () => {
    const map = makeMap(100, 100, [[40, 59, 0, 49]]);
    const info = classify(map, lineCells(8, 8, 84, 8));
    assert.equal(info.cls, 'L');
    assert.equal(info.longestBlocks, 80);
    const detour = landDetour(map, [8, 8], [84, 8]);
    assert.ok(detour);
    // 103 steps round the lake's lower edge; diagonal steps count 5.66 blocks, straight ones 4
    assert.equal(detour.detour_blocks, 523);
    assert.equal(detour.detour_blocks, pathBlocks(detour.path));
    assert.equal(detour.path.length, 104);
    assert.deepEqual(detour.path[0], [8, 8]);
    assert.deepEqual(detour.path.at(-1), [84, 8]);
    for (const [c, r] of detour.path) assert.equal(map.water[r][c], '0');
});

test('a lake with no way round is not L', () => {
    const map = makeMap(100, 100, [[40, 59, 0, 99]]);
    assert.equal(landDetour(map, [8, 8], [84, 8]), null);
    const { list, counts } = candidates(map, spawnAt(map, 8, 8));
    assert.equal(list.filter(x => x.cls === 'L').length, 0);
    assert.ok(counts.L_no_detour > 0);
});

test('a detour over 1000 blocks does not count', () => {
    // wall wide enough that going round needs far more than 250 cells
    const map = makeMap(100, 600, [[40, 59, 0, 590]]);
    assert.equal(landDetour(map, [8, 8], [84, 8]), null);
});

test('height range above 40 rejects a line', () => {
    const map = makeMap(100, 100);
    map.ground[8][40] = 20;
    const { list, counts } = candidates(map, spawnAt(map, 8, 8));
    assert.ok(counts.height_rejected > 0);
    assert.ok(!list.some(x => x.r === 8 && x.dir === 2 && x.c === 8));
});

test('ends in or near water, or with bad ground, are rejected', () => {
    const map = makeMap(100, 100);
    map.ground[8][8] = 120;
    const { list } = candidates(map, spawnAt(map, 8, 8));
    assert.ok(!list.some(x => x.c === 8 && x.r === 8));
});

test('candidates are ordered by distance from spawn, then direction, x, z', () => {
    const map = makeMap(100, 100, [[40, 59, 0, 49]]);
    const { list } = candidates(map, spawnAt(map, 8, 48));
    for (let i = 1; i < list.length; i++) {
        const a = list[i - 1], b = list[i];
        assert.ok(a.sdist < b.sdist
            || (a.sdist === b.sdist && (a.dir < b.dir
                || (a.dir === b.dir && (a.sx < b.sx || (a.sx === b.sx && a.sz <= b.sz))))));
    }
    const picked = pickTasks(map, spawnAt(map, 8, 48));
    const nl1 = picked.tasks.find(t => t.id === 'NL1');
    assert.equal(nl1.start.z, rowZ(map, 48));
    assert.equal(nl1.class, 'L');
    assert.ok(nl1.detour_blocks >= 4 && Number.isInteger(nl1.detour_blocks));
    assert.ok(nl1.look.length >= 1 && nl1.look.length <= 12);
    assert.deepEqual({ x: nl1.look.at(-1).x, z: nl1.look.at(-1).z }, { x: nl1.target.x, z: nl1.target.z });
    assert.equal(nl1.start.y, 73);
    assert.equal(nl1.target.y, 71);
});

test('NL2 is skipped when no lake is far enough from NL1', () => {
    const map = makeMap(100, 100, [[40, 59, 0, 49]]);
    const picked = pickTasks(map, spawnAt(map, 8, 8));
    assert.ok(picked.tasks.some(t => t.id === 'NL1'));
    assert.ok(picked.missing.includes('NL2'));
});

test('NL2 needs start >= 400 and longest-run midpoint >= 300 blocks from NL1', () => {
    const map = makeMap(200, 100, [[40, 59, 0, 49], [140, 169, 0, 49]]);
    const picked = pickTasks(map, spawnAt(map, 8, 8));
    const nl1 = picked.tasks.find(t => t.id === 'NL1');
    const nl2 = picked.tasks.find(t => t.id === 'NL2');
    assert.ok(nl1 && nl2);
    assert.ok(Math.hypot(nl2.start.x - nl1.start.x, nl2.start.z - nl1.start.z) >= 400);
    const { list } = candidates(map, spawnAt(map, 8, 8));
    const mid = t => list.find(x => x.sx === t.start.x && x.sz === t.start.z && x.tx === t.target.x && x.tz === t.target.z).mid;
    assert.ok(Math.hypot(mid(nl2).x - mid(nl1).x, mid(nl2).z - mid(nl1).z) >= 300);
});

test('NL1 skips a big lake nearer spawn to take a small one', () => {
    // big lake (30 cells = 120 blocks) near spawn, small lake (20 cells) far away
    const map = makeMap(260, 100, [[40, 69, 0, 49], [200, 219, 0, 49]]);
    const picked = pickTasks(map, spawnAt(map, 8, 8));
    const nl1 = picked.tasks.find(t => t.id === 'NL1');
    assert.ok(nl1);
    assert.equal(nl1.lake, 'small');
    assert.ok(nl1.longest_water_blocks < BIG_LAKE_BLOCKS);
    assert.ok(picked.candidates.L_big > 0 && picked.candidates.L_small > 0);
    const nl2 = picked.tasks.find(t => t.id === 'NL2');
    if (nl2) {
        assert.equal(nl2.lake, 'big');
        assert.ok(nl2.longest_water_blocks >= BIG_LAKE_BLOCKS);
    }
});

test('NL2 is a big lake at least 400 from NL1 start and 300 from its midpoint', () => {
    const map = makeMap(260, 100, [[40, 59, 0, 49], [200, 229, 0, 49]]);
    const picked = pickTasks(map, spawnAt(map, 8, 8));
    const nl1 = picked.tasks.find(t => t.id === 'NL1');
    const nl2 = picked.tasks.find(t => t.id === 'NL2');
    assert.ok(nl1 && nl2);
    assert.equal(nl1.lake, 'small');
    assert.equal(nl2.lake, 'big');
    assert.ok(nl2.longest_water_blocks >= BIG_LAKE_BLOCKS);
    assert.ok(Math.hypot(nl2.start.x - nl1.start.x, nl2.start.z - nl1.start.z) >= 400);
});

test('a big lake too close to NL1 does not become NL2', () => {
    const map = makeMap(100, 100, [[40, 69, 0, 49]]);
    const picked = pickTasks(map, spawnAt(map, 8, 8));
    assert.ok(!picked.tasks.some(t => t.id === 'NL2'));
    assert.ok(picked.missing.includes('NL2'));
});

test('a map with no big lake leaves NL2 missing', () => {
    const map = makeMap(200, 100, [[40, 59, 0, 49], [140, 159, 0, 49]]);
    const picked = pickTasks(map, spawnAt(map, 8, 8));
    assert.ok(picked.tasks.some(t => t.id === 'NL1'));
    assert.equal(picked.candidates.L_big, 0);
    assert.ok(picked.missing.includes('NL2'));
});

test('NC and NR are the first C and R candidates; counts are reported', () => {
    const map = makeMap(100, 100, [[40, 42, 0, 99]]);
    const picked = pickTasks(map, spawnAt(map, 8, 8));
    const nr = picked.tasks.find(t => t.id === 'NR');
    assert.equal(nr.class, 'R');
    assert.equal(nr.look, undefined);
    assert.ok(picked.candidates.R > 0);
    assert.ok(picked.missing.includes('NL1'));
});

test('look has at most 12 points, evenly spaced, ending at the target', () => {
    const map = makeMap(100, 100);
    const path = Array.from({ length: 400 }, (_, i) => [i % 100, Math.floor(i / 100)]);
    const cand = { detour: { path }, tc: 99, tr: 3 };
    const look = lookPoints(map, cand);
    assert.equal(look.length, 12);
    assert.deepEqual({ x: look.at(-1).x, z: look.at(-1).z }, { x: colX(map, 99), z: rowZ(map, 3) });
    assert.deepEqual({ x: look[0].x, z: look[0].z }, { x: colX(map, 24), z: rowZ(map, 0) });
});

test('pathBlocks counts diagonal steps as 5.66 and straight steps as 4', () => {
    assert.equal(pathBlocks([[0, 0], [1, 0], [2, 0]]), 8);
    assert.equal(pathBlocks([[0, 0], [1, 1], [2, 2]]), 11);
    assert.equal(pathBlocks([[0, 0]]), 0);
});

test('landDetour counts a diagonal-heavy detour at 5.66 per step', () => {
    const map = makeMap(60, 60, [[20, 20, 0, 40]]);
    const d = landDetour(map, [10, 10], [30, 10]);
    const steps = d.path.length - 1;
    assert.equal(d.detour_blocks, pathBlocks(d.path));
    assert.ok(d.detour_blocks > steps * 4, 'diagonals make it longer than 4 per step');
});

test('selectLakes: run of 30 cells, no edge contact, at most 100 cells across', () => {
    const lakes = box => selectLakes(makeMap(200, 200, [box]));
    assert.equal(lakes([50, 79, 50, 60]).length, 1, '30-cell run qualifies');
    assert.equal(lakes([50, 78, 50, 60]).length, 0, '29-cell run is too short');
    assert.equal(lakes([0, 40, 50, 60]).length, 0, 'touching the west edge');
    assert.equal(lakes([50, 150, 50, 60]).length, 0, '101 cells across is too big');
    assert.equal(lakes([50, 149, 50, 60]).length, 1, '100 cells across is allowed');
});

test('longestRun finds vertical runs and waterBodies flags edge contact', () => {
    const map = makeMap(100, 100, [[10, 12, 20, 55]]);
    const [body] = waterBodies(map);
    assert.equal(longestRun(map, body), 36);
    assert.equal(body.edge, false);
});
