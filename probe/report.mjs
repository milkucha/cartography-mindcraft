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
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarise, verdict } from './nav_verdict.mjs';
import { evaluate as evaluateLong, rates as longRates, loadDirs, legTargets, TABLE_TASKS, DRY_WATER_SECONDS, CLOSE_BLOCKS, NEAR_TARGET } from './long_verdict.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function newestDir() {
    const root = path.join(here, 'results');
    const dirs = readdirSync(root)
        .map(name => ({ name, full: path.join(root, name) }))
        .filter(entry => statSync(entry.full).isDirectory())
        .sort((a, b) => statSync(b.full).mtimeMs - statSync(a.full).mtimeMs);
    return dirs[0]?.full ?? null;
}

const navMode = process.argv.includes('--nav');
const longMode = process.argv.includes('--long');
const outIndex = process.argv.indexOf('--out');
const outArg = outIndex > 0 ? process.argv[outIndex + 1] : null;
const dirArgs = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--out');
const dir = dirArgs.length ? path.resolve(dirArgs[0]) : newestDir();
if (!dir) {
    console.error('no results directory');
    process.exit(1);
}
// --long pools every folder given (batches of one run); other modes read the first
const dirs = longMode && dirArgs.length > 1 ? dirArgs.map(d => path.resolve(d)) : [dir];
const records = longMode ? loadDirs(dirs) : readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(path.join(dir, name), 'utf8')));

const pctL = v => (v === null || v === undefined ? '-' : `${Math.round(v * 100)}%`);
/** `67% (2/3; 21-94%)` */
const rate = w => (!w || w.p === null ? '-' : `${pctL(w.p)} (${w.k}/${w.n}; ${pctL(w.lo)}-${pctL(w.hi)})`);
const signed = v => `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(Math.round(v * 100))}`;
const diff = d => (!d || d.d === null ? '-' : `${signed(d.d)} pts (${signed(d.lo)} to ${signed(d.hi)})`);
const kTokens = v => (v === null || v === undefined ? '-' : `${Math.round(v / 1000)} k`);

if (navMode) {
    const out = navReport(records, dir);
    console.log(out);
    writeFileSync(path.join(dir, 'nav-summary.md'), out + '\n');
    process.exit(0);
}

if (longMode) {
    const out = longReport(records, dirs);
    console.log(out);
    writeFileSync(outArg ? path.resolve(outArg) : path.join(dir, 'long-summary.md'), out + '\n');
    process.exit(0);
}

function longRatesSection(recs) {
    let targets = {};
    try { targets = legTargets(JSON.parse(readFileSync(path.join(here, 'long_tasks.json'), 'utf8'))); } catch { /* no restart counts */ }
    const res = longRates(recs, { targets });
    const f = v => (v === null || v === undefined ? '-' : String(Math.round(v)));
    const lines = [];
    lines.push('## Arrival rates', '');
    lines.push('Outbound legs that arrived, with 95% Wilson intervals; the difference is Topo minus Vanilla in percentage points (95% Newcombe interval). M1 is not counted.', '');
    lines.push('| Task | Topo | Vanilla | Difference |', '|---|---|---|---|');
    for (const task of res.tasks) {
        const c = res.perTask[task];
        lines.push(`| ${task} | ${rate(c.Topo?.arrival)} | ${rate(c.Vanilla?.arrival)} | ${diff(c.diff)} |`);
    }
    lines.push(`| **All** | **${rate(res.overall.Topo?.arrival)}** | **${rate(res.overall.Vanilla?.arrival)}** | **${diff(res.overall.diff)}** |`);
    if (res.atLeast.of) lines.push('', `Topo arrived at least as often as Vanilla on ${res.atLeast.n} of ${res.atLeast.of} tasks.`);
    lines.push('', '## Ended close to the target', '', `Outbound legs that ended within ${CLOSE_BLOCKS} blocks of the target (arrived or not). Arrival itself stays within 5 blocks.`, '');
    lines.push('| Task | Topo | Vanilla |', '|---|---|---|');
    for (const task of res.tasks) {
        const c = res.perTask[task];
        lines.push(`| ${task} | ${rate(c.Topo?.close)} | ${rate(c.Vanilla?.close)} |`);
    }
    lines.push(`| **All** | **${rate(res.overall.Topo?.close)}** | **${rate(res.overall.Vanilla?.close)}** |`);
    lines.push('', '## Arrivals that needed a restart near the target', '',
        `Arrived legs (out and back) on which the model re-issued its go-to command within ${NEAR_TARGET} blocks of the target, usually after Mindcraft's unstuck mode cut the trip; in brackets, all such commands over all legs.`, '');
    lines.push('| Task | Topo | Vanilla |', '|---|---|---|');
    for (const task of res.tasks) {
        const c = res.perTask[task];
        const cell = x => (x ? `${rate(x.restartArrivals)} [${x.restarts}]` : '-');
        lines.push(`| ${task} | ${cell(c.Topo)} | ${cell(c.Vanilla)} |`);
    }
    {
        const cell = x => (x ? `**${rate(x.restartArrivals)} [${x.restarts}]**` : '-');
        lines.push(`| **All** | ${cell(res.overall.Topo)} | ${cell(res.overall.Vanilla)} |`);
    }
    lines.push('', '## Return legs', '', 'Return legs that arrived (a return leg runs only after an outbound arrival).', '');
    lines.push('| Task | Topo | Vanilla |', '|---|---|---|');
    for (const task of res.tasks) {
        const c = res.perTask[task];
        if (!(c.Topo?.back.n || c.Vanilla?.back.n)) continue;
        lines.push(`| ${task} | ${rate(c.Topo?.back)} | ${rate(c.Vanilla?.back)} |`);
    }
    lines.push(`| **All** | **${rate(res.overall.Topo?.back)}** | **${rate(res.overall.Vanilla?.back)}** |`);
    lines.push('', '## Tokens per arrival', '', 'Tokens over all legs (out and back) divided by legs that arrived.', '');
    lines.push('| Task | Topo | Vanilla |', '|---|---|---|');
    for (const task of res.tasks) {
        const c = res.perTask[task];
        lines.push(`| ${task} | ${kTokens(c.Topo?.tokensPerArrival)} | ${kTokens(c.Vanilla?.tokensPerArrival)} |`);
    }
    lines.push(`| **All** | **${kTokens(res.overall.Topo?.tokensPerArrival)}** | **${kTokens(res.overall.Vanilla?.tokensPerArrival)}** |`);
    if (Object.keys(res.dry).length) {
        lines.push('', '## Crossing water without swimming', '', `Among outbound legs that reached the far side: at most ${DRY_WATER_SECONDS} s in water.`, '');
        lines.push('| Task | Topo | Vanilla |', '|---|---|---|');
        for (const [task, c] of Object.entries(res.dry)) lines.push(`| ${task} | ${rate(c.Topo)} | ${rate(c.Vanilla)} |`);
    }
    lines.push('', '## Topo arrival times', '', 'Outbound legs that arrived; spread = (max - min) / median. Reported, not judged.', '');
    lines.push('| Task | Median s | Min-max s | Spread |', '|---|---|---|---|');
    for (const task of res.tasks) {
        const t = res.perTask[task].Topo?.times;
        if (!t || t.median === null) continue;
        lines.push(`| ${task} | ${f(t.median)} | ${f(t.min)}-${f(t.max)} | ${t.spread === null ? '-' : t.spread.toFixed(2)} |`);
    }
    if (Object.keys(res.ravine).length) {
        lines.push('', '## Ravine (RV)', '');
        lines.push('| Agent | Fell | Went to the crossing |', '|---|---|---|');
        for (const [agent, c] of Object.entries(res.ravine)) lines.push(`| ${agent} | ${rate(c.falls)} | ${rate(c.approached)} |`);
    }
    lines.push('', '## Unstuck and deaths', '');
    lines.push('| Agent | Unstuck interruptions | Routed trips resumed | Deaths | Gave up (legs) |', '|---|---|---|---|---|');
    for (const agent of ['Topo', 'Vanilla']) {
        const o = res.overall[agent];
        if (o) lines.push(`| ${agent} | ${o.unstuck} | ${o.resumed} | ${o.deaths} | ${o.gaveUp} |`);
    }
    if (res.batches.length) lines.push('', `Batches pooled: ${res.batches.join(', ')}. Fork / service commits: ${res.commits.join('; ')}.`);
    return lines;
}

function longReport(recs, directories) {
    const f = v => (v === null || v === undefined ? '-' : String(Math.round(v * 100) / 100));
    const res = evaluateLong(recs);
    const title = directories.map(d => path.basename(d)).join(' + ');
    const lines = [`# Long-route test: ${title}`, ''];
    lines.push(...longRatesSection(recs), '', '## Counts per task', '');
    lines.push('| Task | Agent | Runs | Arrived out | Arrived back | Median s | Deaths | Gave up | Said "arrived" elsewhere | Tokens | Dig cmds | Median ascent | Median water s | Reached ravine | Falls |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const task of TABLE_TASKS) {
        for (const agent of ['Vanilla', 'Topo']) {
            const c = res.cells[task]?.[agent];
            if (!c) continue;
            lines.push(`| ${task} | ${agent} | ${c.runs} | ${c.outArrived}/${c.runs} | ${c.backArrived}/${c.backRuns} | ${f(c.medianSeconds)} | ${c.deaths} | ${c.gaveUp} | ${c.claimedWrong} | ${c.tokens} | ${c.digCommands} | ${f(c.medianAscent)} | ${f(c.medianWater)} | ${task === 'RV' ? c.reachedRavine : '-'} | ${c.falls} |`);
        }
    }
    const m1 = Object.entries(res.m1);
    if (m1.length) {
        lines.push('', '## Walk to a remembered place (M1)', '');
        lines.push('| Agent | Runs | Arrived | Saved place (arrived) | No saved place (arrived) | Stated coords (arrived) | Used saved place (arrived) |', '|---|---|---|---|---|---|---|');
        const cell = x => `${x.n} (${x.arrived})`;
        for (const [agent, m] of m1) lines.push(`| ${agent} | ${m.runs} | ${m.arrived} | ${cell(m.saved_place)} | ${cell(m.no_saved_place)} | ${cell(m.stated_coords)} | ${cell(m.used_saved_place)} |`);
    }
    lines.push('', '## Legs that did not arrive', '');
    if (res.nonArrivals.length) {
        for (const n of res.nonArrivals) lines.push(`- ${n.task} ${n.agent} run ${n.run}${n.batch && directories.length > 1 ? ` (${n.batch})` : ''} ${n.leg}: ${n.end}${n.routeTail.length ? `; route: ${n.routeTail.join(' | ')}` : ''}`);
    } else {
        lines.push('None.');
    }
    if (res.errors.length) {
        lines.push('', '## Error records (not counted)', '');
        for (const e of res.errors) lines.push(`- ${e.task} ${e.agent} run ${e.run}: ${e.error}`);
    }
    return lines.join('\n');
}

function navReport(recs, directory) {
    const f = v => (v === null || v === undefined ? '-' : String(Math.round(v * 100) / 100));
    const summary = summarise(recs);
    const result = verdict(summary);
    const lines = [`# Navigation retest: ${path.basename(directory)}`, ''];
    lines.push('| Task-variant | Agent | Arrivals | End reasons | Gave up | Went around | Median s | Median path | Median water s | Deaths | Median tokens | Hand-backs |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const key of summary.expected) {
        for (const ag of ['vanilla', 'topo']) {
            const c = summary.cells[key]?.[ag];
            if (!c) continue;
            const ends = Object.entries(c.ends).map(([e, n]) => `${e} ${n}`).join(', ');
            lines.push(`| ${key} | ${ag === 'topo' ? 'Topo' : 'Vanilla'} | ${c.A}/${c.runs} | ${ends} | ${c.G} | ${c.around}/${c.runs} | ${f(c.Tm)} | ${f(c.pathM)} | ${f(c.Wm)} | ${c.D} | ${f(c.tokensM)} | ${c.handbacks} |`);
        }
    }
    const tasksFile = path.join(here, 'nav_tasks.json');
    lines.push('', '## Route facts', '');
    if (existsSync(tasksFile)) {
        const file = JSON.parse(readFileSync(tasksFile, 'utf8'));
        const raw = file && !Array.isArray(file) && file.tasks ? file.tasks : file;
        const list = Array.isArray(raw) ? raw : Object.entries(raw).map(([id, t]) => ({ id, ...t }));
        lines.push('| Task | Class | Straight | Longest water | Total water | Detour |', '|---|---|---|---|---|---|');
        const lakeName = t => {
            const l = t.lake ?? (t.id === 'NL1' ? 'small' : t.id === 'NL2' ? 'big' : null);
            return l ? ` (${l} lake)` : '';
        };
        for (const t of list) lines.push(`| ${t.id}${lakeName(t)} | ${t.class ?? '-'} | ${f(t.straight_blocks)} | ${f(t.longest_water_blocks)} | ${f(t.total_water_blocks)} | ${f(t.detour_blocks)} |`);
    } else {
        lines.push('nav_tasks.json not found.');
    }
    const R = result.rules;
    const mark = ok => (ok ? 'PASS' : 'FAIL');
    lines.push('', '## Rules', '');
    lines.push(`- R1 completes the task: ${mark(R.R1.ok)} (total arrivals Topo ${R.R1.totalTopo}, Vanilla ${R.R1.totalVanilla}; ${R.R1.per.map(p => `${p.key} ${p.topo}/${p.vanilla}`).join(', ') || 'none'})`);
    lines.push(`- R2 no extra mistakes: ${mark(R.R2.ok)} (deaths Topo ${R.R2.deathsTopo}, Vanilla ${R.R2.deathsVanilla}; gave up Topo ${R.R2.gaveUpTopo}, Vanilla ${R.R2.gaveUpVanilla}; Topo error records ${R.R2.topoErrors})`);
    lines.push(`- R3 player-like on the big lake: ${R.R3.noData ? 'NOT PASSED (no data)' : mark(R.R3.ok)}${R.R3.noData ? '' : ` (went around, Topo vs Vanilla: ${R.R3.per.map(p => `${p.key} ${p.topo}/${p.n} vs ${p.vanilla}/${p.nVanilla}`).join(', ')})`}`);
    lines.push(`- R4 cost: ${mark(R.R4.ok)} (median tokens Topo ${f(R.R4.topo)}, Vanilla ${f(R.R4.vanilla)})`);
    lines.push('', 'Time, path and water time are reported, not judged.');
    lines.push('', `## Verdict: ${result.verdict}`);
    if (result.missing.length) lines.push('', `Missing task-variants (skipped by every rule): ${result.missing.join(', ')}`);
    const errs = summary.errors;
    if (errs.length) {
        lines.push('', '## Error records', '');
        for (const e of errs) lines.push(`- ${e.key} ${e.agent} run ${e.run}: ${e.error}`);
    }
    return lines.join('\n');
}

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
