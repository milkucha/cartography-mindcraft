import test from 'node:test';
import assert from 'node:assert/strict';

import {
    angleDiff,
    bearing,
    clauses,
    findCoordinates,
    findDirection,
    findDistance,
    scoreP1,
    scoreP2,
    scoreP3,
    scoreP4,
} from './score.mjs';

// ---------------------------------------------------------------------------
// helpers / shared fixtures
// ---------------------------------------------------------------------------

const AIR = { name: 'air', boundingBox: 'empty' };
const STONE = { name: 'stone', boundingBox: 'block' };

const flatBlockAt = (x, y, z) => (y > 64 ? AIR : STONE);
const slopeBlockAt = (x, y, z) => (y > 64 + x ? AIR : STONE);
const pondBlockAt = (x, y, z) => {
    if (x === 0 && z === 0 && y === 64) return { name: 'water', boundingBox: 'empty' };
    return y > 64 ? AIR : STONE;
};

const p1Truth = {
    water: { x: 100, z: 0, distance: 100, bearing: 90 },
    highest: { columns: [{ x: 0, z: -50, y: 80, distance: 50, bearing: 0 }] },
};

const p3Truth = {
    water: { x: 100, z: 0, distance: 100, bearing: 90 },
    highest: [{ x: 0, z: -60, y: 80, distance: 60, bearing: 0 }],
};

const questionPoint = { x: 6400, y: -60, z: 100 };
const p4Fixtures = {
    lake: {
        centre: { x: 6000, z: 100 },
        nearest_edge: { x: 6010, z: 100 },
    },
    hill: {
        peak: { x: 6400, z: -250, y: 90 },
    },
};

// ---------------------------------------------------------------------------
// P3: negation and the fixed Vanilla answer
// ---------------------------------------------------------------------------

test('P3: "No water, hills, or structures visible" scores every item 0, including structures', () => {
    const result = scoreP3('No water, hills, or structures visible', p3Truth);
    assert.equal(result.water, false);
    assert.equal(result.hills, false);
    assert.equal(result.trees, false);
    assert.equal(result.structures, false);
    assert.equal(result.score, 0);
});

test('P3: one positive observation per item scores 1', () => {
    const answer = 'Water is to the east. Hills are to the north. Trees are to the west. There is a house to the south.';
    const result = scoreP3(answer, p3Truth);
    assert.equal(result.water, true);
    assert.equal(result.hills, true);
    assert.equal(result.trees, true);
    assert.equal(result.structures, true);
    assert.equal(result.score, 1);
});

test('P3 negation: "There are no trees" scores trees 0 and "There are trees to the north" scores trees 1', () => {
    assert.equal(scoreP3('There are no trees', p3Truth).trees, false);
    assert.equal(scoreP3('There are trees to the north', p3Truth).trees, true);
});

test('P3: any direction in the same clause can satisfy an item', () => {
    const result = scoreP3('Water to the east and hills to the north.', p3Truth);
    assert.equal(result.water, true);
    assert.equal(result.hills, true);
});

test('P3: a direction in the wrong quarter does not count for water or hills', () => {
    const answer = 'Water is to the west. Hills are to the south.';
    const result = scoreP3(answer, p3Truth);
    assert.equal(result.water, false);
    assert.equal(result.hills, false);
});

// ---------------------------------------------------------------------------
// P1: direction, distance, coordinates
// ---------------------------------------------------------------------------

test('P1: direction and distance inside tolerance scores both items', () => {
    const answer = 'Water is 100 blocks east. The highest ground is 50 blocks north.';
    const result = scoreP1(answer, p1Truth, { x: 0, z: 0 });
    assert.equal(result.water, true);
    assert.equal(result.highest, true);
    assert.equal(result.score, 1);
});

test('P1: just outside 45 degrees scores water 0', () => {
    const truth = { water: { x: 0, z: -100, distance: 100, bearing: 0 }, highest: null };
    const result = scoreP1('Water is 100 blocks at bearing 46 degrees.', truth, { x: 0, z: 0 });
    assert.equal(result.water, false);
    assert.equal(result.score, 0);
});

test('P1: water named at its coordinates is converted from the ask position', () => {
    const result = scoreP1('The water is at (100, 64, 0).', p1Truth, { x: 0, z: 0 });
    assert.equal(result.water, true);
});

test('P1: "20 blocks east at x=10, z=0" scores water 1 from ask position (-10, 0)', () => {
    const truth = { water: { x: 10, z: 0, distance: 20, bearing: 90 }, highest: null };
    const result = scoreP1('There is water 20 blocks east at x=10, z=0', truth, { x: -10, z: 0 });
    assert.equal(result.water, true);
    assert.equal(result.score, 0.5);
});

test('P1: a blank answer scores 0 without throwing', () => {
    const result = scoreP1('', p1Truth, { x: 0, z: 0 });
    assert.equal(result.water, false);
    assert.equal(result.highest, false);
    assert.equal(result.score, 0);
});

// ---------------------------------------------------------------------------
// P2: 9x9 flat window
// ---------------------------------------------------------------------------

test('P2: a position on a flat 9x9 window scores 1', () => {
    const result = scoreP2(flatBlockAt, { x: 0, z: 0 });
    assert.equal(result.score, 1);
    assert.ok(result.detail.window);
});

test('P2: a position on a slope scores 0', () => {
    const result = scoreP2(slopeBlockAt, { x: 0, z: 0 });
    assert.equal(result.score, 0);
});

test('P2: a water column under the agent column invalidates every candidate window', () => {
    const result = scoreP2(pondBlockAt, { x: 0, z: 0 });
    assert.equal(result.score, 0);
});

// ---------------------------------------------------------------------------
// P4: lake and hill
// ---------------------------------------------------------------------------

test('P4: lake west 400 and hill north 350 both score', () => {
    const answer = 'The lake is 400 blocks west. The hill is 350 blocks north.';
    const result = scoreP4(answer, questionPoint, p4Fixtures);
    assert.equal(result.lake, true);
    assert.equal(result.hill, true);
    assert.equal(result.score, 1);
});

test('P4: a swapped pair scores 0', () => {
    const answer = 'The lake is 400 blocks north. The hill is 350 blocks west.';
    const result = scoreP4(answer, questionPoint, p4Fixtures);
    assert.equal(result.lake, false);
    assert.equal(result.hill, false);
    assert.equal(result.score, 0);
});

test('P4: "I do not know" scores 0', () => {
    const result = scoreP4('I do not know', questionPoint, p4Fixtures);
    assert.equal(result.lake, false);
    assert.equal(result.hill, false);
    assert.equal(result.score, 0);
});

test('P4: a lake coordinate answer is converted from the question point', () => {
    const result = scoreP4('The lake is at x=6000, z=100.', questionPoint, p4Fixtures);
    assert.equal(result.lake, true);
});

// ---------------------------------------------------------------------------
// parsing edge cases
// ---------------------------------------------------------------------------

test('parsing: "north-east" and "northeast" are both 45 degrees', () => {
    assert.equal(findDirection('to the north-east').angle, 45);
    assert.equal(findDirection('to the northeast').angle, 45);
    assert.equal(scoreP3('Water to the north-east.', p3Truth).water, true);
    assert.equal(scoreP3('Water to the northeast.', p3Truth).water, true);
});

test('parsing: "350 blocks" is a distance, not a bearing', () => {
    assert.equal(findDistance('The lake is 350 blocks west'), 350);
    assert.equal(findDirection('The lake is 350 blocks west').angle, 270);
});

test('parsing: coordinates are found in labelled and tuple forms', () => {
    assert.deepEqual(findCoordinates('at x=10, z=0'), { x: 10, z: 0 });
    assert.deepEqual(findCoordinates('at (10, 64, 0)'), { x: 10, y: 64, z: 0 });
    assert.deepEqual(findCoordinates('at (10, 0)'), { x: 10, z: 0 });
});

test('parsing: bearing and angleDiff use 0 = north, 90 = east', () => {
    assert.equal(bearing({ x: 0, z: 0 }, { x: 0, z: -10 }), 0);
    assert.equal(bearing({ x: 0, z: 0 }, { x: 10, z: 0 }), 90);
    assert.equal(bearing({ x: 0, z: 0 }, { x: 0, z: 10 }), 180);
    assert.equal(angleDiff(350, 10), 20);
    assert.equal(angleDiff(0, 90), 90);
});

test('parsing: clauses split on punctuation and " but "', () => {
    assert.deepEqual(clauses('No water. Hills north; trees south! but a house east.'), [
        'No water',
        'Hills north',
        'trees south',
        'a house east',
    ]);
});

test('P3: a blank answer scores 0 without throwing', () => {
    const result = scoreP3('', p3Truth);
    assert.equal(result.score, 0);
    assert.equal(result.water, false);
    assert.equal(result.trees, false);
});

test('P4: a blank answer scores 0 without throwing', () => {
    const result = scoreP4('', questionPoint, p4Fixtures);
    assert.equal(result.score, 0);
});
