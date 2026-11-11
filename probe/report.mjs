/**
 * Turn probe result JSON files into a Markdown report.
 *
 *   node probe/report.mjs [results-dir]
 *
 * Without a directory it picks the newest `probe/results/<date>-<build>`.
 * Prints per task and agent: runs completed, arrivals or mean score, median and
 * min-to-max seconds, path length, stuck events, tokens, prompt tokens per
 * request; then the per-run navigation records and the far-line comparison.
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
const mean = values => {
    const list = values.filter(v => Number.isFinite(v));
    return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
};
const range = values => {
    const list = values.filter(v => Number.isFinite(v));
    return list.length ? `${Math.min(...list)}-${Math.max(...list)}` : '-';
};
const arrivals = runs => `${runs.filter(r => r.metrics?.arrived).length}/${runs.length}`;
const num = value => (value === null || value === undefined ? '-' : String(Math.round(value * 100) / 100));
const pct = (value) => (value === null || value === undefined ? '-' : `${Math.round(100 * value)}%`);

const tasks = ['W1', 'W2', 'W3', 'N2', 'P1', 'P2', 'P3', 'P4'];
const agents = ['Vanilla', 'Eyes', 'Topo'];
const navigation = new Set(['W1', 'W2', 'W3', 'N2']);
const rows = [];
for (const task of tasks) {
    for (const agent of agents) {
        const runs = records.filter(r => r.task === task && r.agent === agent && !r.variant && !r.error);
        if (runs.length === 0) continue;
        const scored = runs.map(r => r.score?.score ?? r.metrics?.score);
        const tokens = runs.map(r => r.tokens?.total);
        const perRequest = runs.map(r => r.tokens?.prompt_per_request);
        const outcome = navigation.has(task)
            ? arrivals(runs)
            : `${pct(mean(scored))} (mean score)`;
        rows.push([
            task, agent, `${runs.length}/${runs.length}`,
            outcome,
            num(median(runs.map(r => r.metrics?.seconds))),
            range(runs.map(r => r.metrics?.seconds)),
            navigation.has(task) ? num(median(runs.map(r => r.metrics?.path_length))) : '-',
            navigation.has(task) ? runs.reduce((a, r) => a + (r.metrics?.stuck_events ?? 0), 0) : '-',
            num(median(tokens)),
            num(median(perRequest)),
        ].join(' | '));
    }
}

const build = records[0]?.build ?? path.basename(dir);
const feed = records[0]?.feed ?? '?';
console.log(`# Probe results: ${build} (feed: ${feed})`);
console.log('');
console.log(`Runs: ${records.length}. Directory: \`${dir}\`.`);
const errors = records.filter(r => r.error);
if (errors.length) {
    console.log('');
    console.log(`**${errors.length} run(s) ended with an error and are not counted:**`);
    for (const r of errors) console.log(`- ${r.task} ${r.agent} ${r.run}: ${r.error}`);
}
console.log('');
console.log('| Task | Agent | Runs | Arrived / score | Median s | s range | Median path | Stuck | Median tokens | Tokens/request |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
console.log(rows.map(row => `| ${row} |`).join('\n'));

console.log('');
console.log('## Per-run navigation records');
console.log('');
console.log('| Task | Agent | Run | Arrived | Seconds | Path | Stuck | Route requests |');
console.log('|---|---|---|---|---|---|---|---|');
for (const task of [...navigation]) {
    for (const r of records.filter(x => x.task === task && !x.error).sort((a, b) => (a.agent + a.run).localeCompare(b.agent + b.run))) {
        console.log(`| ${task} | ${r.agent} | ${r.run} | ${r.metrics?.arrived ? 'yes' : 'no'} | ${num(r.metrics?.seconds)} | ${num(r.metrics?.path_length)} | ${r.metrics?.stuck_events ?? '-'} | ${r.route_requests ?? '-'} |`);
    }
}

console.log('');
console.log('## P4 answers');
console.log('');
for (const r of records.filter(x => x.task === 'P4' && !x.error)) {
    console.log(`- **${r.agent} run ${r.run}** (score ${num(r.score?.score)}, overview ${r.metrics?.used_overview ? 'called' : 'not called'}): ${String(r.answer || '').replace(/\s+/g, ' ').slice(0, 400)}`);
}

const farOn = records.filter(r => r.task === 'P1' && r.agent === 'Topo' && !r.variant && !r.error);
const farOff = records.filter(r => r.task === 'P1' && r.agent === 'Topo' && r.variant === 'farline-off' && !r.error);
console.log('');
console.log('## Far-line token check');
if (farOn.length && farOff.length) {
    const on = median(farOn.map(r => r.tokens?.prompt_per_request));
    const off = median(farOff.map(r => r.tokens?.prompt_per_request));
    const ratio = on !== null && off ? on / off : null;
    console.log(`- P1 Topo with the far line: median ${num(on)} prompt tokens/request (${farOn.length} runs)`);
    console.log(`- P1 Topo without the far line: median ${num(off)} prompt tokens/request (${farOff.length} runs)`);
    console.log(`- Ratio: ${num(ratio)} (pass when <= 1.05): ${ratio !== null && ratio <= 1.05 ? 'PASS' : 'FAIL'}`);
} else {
    console.log('- not measured (missing normal or farline-off P1 Topo runs)');
}
const longest = records.filter(r => Number.isFinite(r.max_block_chars)).map(r => r.max_block_chars);
if (longest.length) console.log(`- longest $TOPOGRAPHY block seen: ${Math.max(...longest)} characters (cap 1200)`);

console.log('');
console.log('## Timings and caps');
const speed = records.filter(r => Number.isFinite(r.metrics?.seconds));
if (speed.length) console.log(`- longest task: ${Math.max(...speed.map(r => r.metrics.seconds))} s`);
