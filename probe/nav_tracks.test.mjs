import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTrackSvg, writeTracks, jumpIndices, markersOf, normTask } from './nav_tracks.mjs';
import { buildReplayHtml, commandsOf, writeReplays } from './nav_replay.mjs';

const N = 20;
const map = {
    seed: '0', x0: 0, z0: 0, cell: 4, cols: N, rows: N,
    water: Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, c) => (c >= 8 && c < 12 && r < 14 ? '1' : '0')).join('')),
    ground: Array.from({ length: N }, () => new Array(N).fill(70)),
    top: Array.from({ length: N }, () => new Array(N).fill(72)),
};
const task = { id: 'T1', start: { x: 4, z: 40 }, target: { x: 76, z: 40 }, lake: [] };
const rec = (agent, extra = {}) => ({
    task: 'T1', agent, run: 1, variant: 'cold',
    metrics: { end: 'arrived', deaths: 0, handbacks: 0 },
    samples: [[1, 4, 70, 40], [6, 20, 70, 44], [11, 40, 68, 60], [16, 60, 70, 44], [21, 76, 70, 40]],
    mindcraft_tail: ["parsed command: { commandName: '!goToCoordinates', args: [ 76, 70, 40, 1 ] }"],
    ...extra,
});
const list = [rec('Vanilla'), rec('Topo', { back: { samples: [[1, 76, 70, 40], [6, 40, 70, 44]] } })];

function balanced(svg) {
    const stack = [];
    for (const m of svg.matchAll(/<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>/g)) {
        const [, close, name, , self] = m;
        if (self) continue;
        if (close) assert.equal(stack.pop(), name);
        else stack.push(name);
    }
    assert.equal(stack.length, 0);
}

test('track SVG is well formed and has both agents polylines', () => {
    const svg = buildTrackSvg(map, task, list, 'T1-cold');
    assert.match(svg, /^<svg [^>]*xmlns/);
    balanced(svg);
    assert.match(svg, /class="track" data-agent="Vanilla"/);
    assert.match(svg, /class="track" data-agent="Topo"/);
    assert.match(svg, /class="back" data-agent="Topo"[^>]*stroke-dasharray/);
    assert.match(svg, /fill="#3b7dd8"/);
});

test('deaths are marked at the teleport, give-ups at the end', () => {
    const s = [[1, 0, 70, 0], [2, 5, 70, 0], [3, 200, 70, 200], [4, 205, 70, 200]];
    assert.deepEqual(jumpIndices(s), [1]);
    const ms = markersOf({ samples: s, metrics: { end: 'gave_up', deaths: 1, handbacks: 1 } });
    assert.deepEqual(ms.map(m => m.kind), ['death', 'gaveup', 'handback']);
    assert.equal(ms[0].x, 5);
});

test('M1 task entries use the far point as the start', () => {
    const t = normTask({ id: 'M1', shore: { x: 1, z: 2 }, far_point: { x: 9, z: 8 }, lake_cells: [[4, 4]] });
    assert.deepEqual(t.start, { x: 9, z: 8 });
    assert.deepEqual(t.lake, [[4, 4]]);
    balanced(buildTrackSvg(map, t, list, 'M1'));
});

test('replay HTML embeds the data and the command', () => {
    assert.deepEqual(commandsOf(list[0]), ['!goToCoordinates(76, 70, 40, 1)']);
    const html = buildReplayHtml(map, task, list, 'T1-cold: replay');
    assert.match(html, /<!doctype html>/);
    assert.match(html, /"agent":"Topo"/);
    assert.match(html, /!goToCoordinates\(76, 70, 40, 1\)/);
    assert.match(html, /spread evenly over the run/);
    assert.doesNotMatch(html, /(src|href)="https?:/);
});

test('writers produce files from a results directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navtracks-'));
    try {
        list.forEach((r, i) => fs.writeFileSync(path.join(dir, `r${i}.json`), JSON.stringify(r)));
        const mp = path.join(dir, 'map.json'), tp = path.join(dir, 'tasks.json');
        fs.writeFileSync(mp, JSON.stringify(map));
        fs.writeFileSync(tp, JSON.stringify({ tasks: [{ id: 'T1', start: task.start, target: task.target }] }));
        const a = writeTracks(dir, mp, tp), b = writeReplays(dir, mp, tp);
        assert.equal(path.basename(a[0]), 'T1-cold.svg');
        assert.equal(path.basename(b[0]), 'T1-cold.html');
        balanced(fs.readFileSync(a[0], 'utf8'));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('trackSegments breaks the line at a respawn jump', async () => {
    const { trackSegments } = await import('./nav_tracks.mjs');
    const segs = trackSegments([[0, 0, 64, 0], [1, 3, 64, 0], [2, 200, 64, 0], [3, 203, 64, 0]]);
    assert.equal(segs.length, 2);
    assert.deepEqual(segs.map(s => s.length), [2, 2]);
});

test('replay uses timed events when the record has them', async () => {
    const { timedEvents } = await import('./nav_replay.mjs');
    const rec = { samples: [[0, 0, 64, 0], [10, 5, 64, 0]], events: [[3, 'command', '!goToCoordinates(1, 2, 3, 1)', 0, 64, 0], [7, 'handback', 'route_blocked', 4, 64, 0]] };
    assert.deepEqual(timedEvents(rec), [[3, '!goToCoordinates(1, 2, 3, 1)'], [7, '[handback] route_blocked']]);
});
