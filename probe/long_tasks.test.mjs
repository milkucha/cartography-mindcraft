import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLongTasks, validateLongTask } from './long_tasks.mjs';

test('the frozen file loads with every task and the fields the runner needs', () => {
    const data = loadLongTasks();
    const byId = Object.fromEntries(data.tasks.map(t => [t.id, t]));
    for (const id of ['LC', 'LW1', 'LW2', 'MT', 'RV']) {
        assert.ok(byId[id], id);
        for (const k of ['start', 'target'])
            for (const a of ['x', 'y', 'z']) assert.equal(typeof byId[id][k][a], 'number', `${id}.${k}.${a}`);
    }
    const m1 = byId.M1;
    assert.ok(m1.shore && m1.far_point);
    assert.ok(m1.prompt_show.length > 0 && m1.prompt_walk.length > 0);
    assert.equal(typeof m1.arrive.radius_blocks, 'number');
    assert.equal(typeof m1.arrive.consecutive_samples, 'number');
    assert.ok(m1.lake_cells.length > 0 && m1.lake_cells.every(c => c.length === 2));
});

test('a task missing a required field is rejected with a clear message', () => {
    assert.throws(() => validateLongTask({ id: 'LC', start: { x: 1, y: 2, z: 3 } }), /task LC: .*target/);
    assert.throws(() => validateLongTask({ start: {} }), /id/);
    const data = loadLongTasks();
    const m1 = structuredClone(data.tasks.find(t => t.id === 'M1'));
    delete m1.arrive;
    assert.throws(() => validateLongTask(m1), /task M1: .*arrive/);
});

test('a file missing a task, or unreadable, is rejected', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'longtasks-'));
    const file = path.join(dir, 't.json');
    const data = loadLongTasks();
    writeFileSync(file, JSON.stringify({ ...data, tasks: data.tasks.filter(t => t.id !== 'RV') }));
    assert.throws(() => loadLongTasks(file), /task RV is missing/);
    assert.throws(() => loadLongTasks(path.join(dir, 'nope.json')), /cannot read/);
});
