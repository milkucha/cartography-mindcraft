import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ensurePristine, restoreWorld, longSchedule, PRISTINE } from './world_reset.mjs';

const fresh = () => mkdtempSync(path.join(tmpdir(), 'wr-'));
const writeWorld = (dir, text) => {
    mkdirSync(path.join(dir, 'world', 'region'), { recursive: true });
    writeFileSync(path.join(dir, 'world', 'region', 'r.0.0.mca'), text);
};
const regionText = (dir, name = 'world') => readFileSync(path.join(dir, name, 'region', 'r.0.0.mca'), 'utf8');

test('ensurePristine sets a played world aside, generates a fresh one and copies it', async () => {
    const dir = fresh();
    writeWorld(dir, 'dug');
    let generated = 0;
    const res = await ensurePristine(dir, () => { generated++; writeWorld(dir, 'fresh'); },
        { now: () => new Date('2026-11-13T20:00:00Z') });
    assert.equal(generated, 1);
    assert.equal(res.created, true);
    assert.equal(res.setAside, 'world-used-2026-11-13T20-00-00-000Z');
    assert.equal(regionText(dir, res.setAside), 'dug', 'the played world is kept');
    assert.equal(regionText(dir, PRISTINE), 'fresh');
    // a second call does nothing
    assert.equal((await ensurePristine(dir, () => { generated++; })).created, false);
    assert.equal(generated, 1);
});

test('ensurePristine fails loudly when the server made no world', async () => {
    await assert.rejects(ensurePristine(fresh(), () => {}), /did not create/);
});

test('restoreWorld replaces the played world with the pristine copy', async () => {
    const dir = fresh();
    await ensurePristine(dir, () => writeWorld(dir, 'fresh'));
    writeWorld(dir, 'dug by Vanilla');
    writeFileSync(path.join(dir, 'world', 'extra.dat'), 'x');
    restoreWorld(dir);
    assert.equal(regionText(dir), 'fresh');
    assert.equal(existsSync(path.join(dir, 'world', 'extra.dat')), false);
    assert.equal(regionText(dir, PRISTINE), 'fresh', 'the pristine copy is untouched');
    assert.ok(readdirSync(dir).includes(PRISTINE));
});

test('restoreWorld without a pristine copy refuses', () => {
    assert.throws(() => restoreWorld(fresh()), /no .*world-pristine/);
});

test('longSchedule: one agent keeps every task in one session', () => {
    assert.deepEqual(longSchedule(['LC', 'RV'], ['Topo']), [{ agent: 'Topo', entries: ['LC', 'RV'] }]);
});

test('longSchedule: both agents alternate per task, the first agent alternating', () => {
    assert.deepEqual(longSchedule(['LC', 'LW1', 'RV'], ['Vanilla', 'Topo']).map(s => `${s.agent}:${s.entries.join()}`),
        ['Vanilla:LC', 'Topo:LC', 'Topo:LW1', 'Vanilla:LW1', 'Vanilla:RV', 'Topo:RV']);
});
