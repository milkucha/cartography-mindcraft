/**
 * Turn probe result JSON files into a Markdown table.
 *
 *   node probe/report.mjs [results-dir]
 *
 * Without a directory it picks the newest `probe/results/<date>-<build>`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

function newestDir() {
    const root = path.join(here, 'results');
    const dirs = readdirSync(root)
        .map(name => ({ name, full: path.join(root, name) }))
        .filter(entry => statSync(entry.full).isDirectory())
        .sort((a, b) => statSync(b.full).mtimeMs - statSync(a.full).mtimeMs);
    return dirs[0]?.full ?? null;
}

const dir = process.argv[2] ? path.resolve(process.argv[2]) : newestDir();
if (!dir) {
    console.error('no results directory');
    process.exit(1);
}
const records = readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(path.join(dir, name), 'utf8')));

const median = values => {
    const list = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (list.length === 0) return null;
    const mid = Math.floor(list.length / 2);
    return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
};
const range = values => {
    const list = values.filter(v => Number.isFinite(v));
    return list.length ? `${Math.min(...list)}-${Math.max(...list)}` : '-';
};
const pct = values => `${Math.round(100 * (values.filter(Boolean).length / Math.max(1, values.length)))}%`;
const num = value => (value === null ? '-' : String(Math.round(value * 10) / 10));

const tasks = ['N1', 'N2', 'N3', 'P1', 'P2', 'P3'];
const agents = ['Vanilla', 'Eyes', 'Topo'];
const rows = [];
for (const task of tasks) {
    for (const agent of agents) {
        const runs = records.filter(r => r.task === task && r.agent === agent && !r.error);
        if (runs.length === 0) continue;
        if (task.startsWith('N')) {
            rows.push(`| ${task} | ${agent} | ${pct(runs.map(r => r.metrics?.arrived))} | ${num(median(runs.map(r => r.metrics?.seconds)))} | ${range(runs.map(r => r.metrics?.seconds))} | ${num(median(runs.map(r => r.metrics?.path_length)))} | ${runs.reduce((a, r) => a + (r.metrics?.stuck_events ?? 0), 0)} | - | - |`);
        } else {
            rows.push(`| ${task} | ${agent} | ${pct(runs.map(r => r.correct))} | ${num(median(runs.map(r => r.metrics?.seconds)))} | ${range(runs.map(r => r.metrics?.seconds))} | - | - | ${num(median(runs.map(r => r.tokens?.total)))} | ${range(runs.map(r => r.tokens?.total))} |`);
        }
    }
}

const build = records[0]?.build ?? path.basename(dir);
const feed = records[0]?.feed ?? '?';
console.log(`# Probe results: ${build} (feed: ${feed})`);
console.log('');
console.log(`Runs: ${records.length}. Directory: \`${dir}\`.`);
console.log('');
console.log('| Task | Agent | Arrived / correct | Median s | s range | Median path | Stuck | Median tokens | Token range |');
console.log('|---|---|---|---|---|---|---|---|---|');
console.log(rows.join('\n'));
