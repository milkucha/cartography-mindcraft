// Track maps: one SVG per task (and variant) from a nav results directory.
//   node probe/nav_tracks.mjs <results dir> [--map map.json] [--tasks tasks.json]
// Plain SVG strings, Node built-ins only. Exports helpers shared with nav_replay.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const COLORS = { Vanilla: '#e8590c', Topo: '#7b2cbf' };
export const colorOf = agent => COLORS[agent] || '#2b8a3e';
const Y_LO = 50, Y_HI = 280;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f1 = n => Math.round(n * 10) / 10;

/** Normalise a task entry: start/target as {x,z}, plus M1 lake cells. */
export function normTask(t) {
    if (t.far_point) return { id: t.id, start: t.far_point, target: t.shore, lake: t.lake_cells || [] };
    return { id: t.id, start: t.start, target: t.target, lake: [] };
}

export function loadTasks(file) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const out = {};
    for (const t of j.tasks || []) out[t.id] = normTask(t);
    return out;
}

/** Read every record (a JSON with task and samples) in the directory. */
export function loadRecords(dir) {
    const recs = [];
    for (const f of fs.readdirSync(dir).sort()) {
        if (!f.endsWith('.json')) continue;
        let r;
        try { r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
        if (!r || !r.task || !Array.isArray(r.samples)) continue;
        recs.push(r);
    }
    return recs;
}

export const groupKey = r => (r.variant ? `${r.task}-${r.variant}` : String(r.task));

export function groupRecords(recs) {
    const g = new Map();
    for (const r of recs) {
        const k = groupKey(r);
        if (!g.has(k)) g.set(k, []);
        g.get(k).push(r);
    }
    for (const list of g.values())
        list.sort((a, b) => String(a.agent).localeCompare(String(b.agent)) || (a.run || 0) - (b.run || 0));
    return g;
}

/** Index of the last sample before each teleport (respawn after a death). */
export function jumpIndices(samples, limit = 60) {
    const out = [];
    for (let i = 1; i < samples.length; i++)
        if (Math.hypot(samples[i][1] - samples[i - 1][1], samples[i][3] - samples[i - 1][3]) > limit) out.push(i - 1);
    return out;
}

/** Markers for a record: {kind: death|gaveup|handback, x, y, z, i}. */
export function markersOf(r) {
    const s = r.samples, m = r.metrics || {}, out = [];
    if (!s.length) return out;
    const last = s.length - 1;
    if (m.deaths > 0) {
        const j = jumpIndices(s).slice(0, m.deaths);
        for (const i of j) out.push({ kind: 'death', i, x: s[i][1], y: s[i][2], z: s[i][3] });
        if (!j.length) out.push({ kind: 'death', i: last, x: s[last][1], y: s[last][2], z: s[last][3] });
    }
    if (m.end && m.end !== 'arrived' && m.end !== 'return_arrived')
        out.push({ kind: m.end === 'timeout' ? 'timeout' : 'gaveup', i: last, x: s[last][1], y: s[last][2], z: s[last][3], end: m.end });
    // Hand-backs where they happened when the record carries timed events; else at the end of the track.
    const placed = (r.events || []).filter(e => e[1] === 'handback' && Number.isFinite(e[3]) && Number.isFinite(e[5]));
    if (placed.length)
        for (const e of placed) out.push({ kind: 'handback', i: last, x: e[3], y: e[4], z: e[5] });
    else if (m.handbacks > 0)
        out.push({ kind: 'handback', i: last, x: s[last][1], y: s[last][2], z: s[last][3] });
    if (m.claimed_at && !m.arrived)
        out.push({ kind: 'claimed', i: last, x: m.claimed_at.x, y: m.claimed_at.y, z: m.claimed_at.z });
    return out;
}

/** Cumulative 3D distance walked at each sample (teleports excluded). */
export function cumDist(samples) {
    const d = [0];
    for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1], b = samples[i];
        const h = Math.hypot(b[1] - a[1], b[3] - a[3]);
        d.push(d[i - 1] + (h > 60 ? 0 : Math.hypot(h, b[2] - a[2])));
    }
    return d;
}

/** Crop (in blocks) around all drawn points, with a margin, clamped to the map. */
export function cropOf(map, points, margin = 40) {
    const mx0 = map.x0, mz0 = map.z0, mx1 = map.x0 + map.cols * map.cell, mz1 = map.z0 + map.rows * map.cell;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of points) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
    if (!isFinite(x0)) { x0 = mx0; z0 = mz0; x1 = mx1; z1 = mz1; }
    x0 = Math.max(mx0, x0 - margin); z0 = Math.max(mz0, z0 - margin);
    x1 = Math.min(mx1, x1 + margin); z1 = Math.min(mz1, z1 + margin);
    if (x1 - x0 < 60) { const c = (x0 + x1) / 2; x0 = c - 30; x1 = c + 30; }
    if (z1 - z0 < 60) { const c = (z0 + z1) / 2; z0 = c - 30; z1 = c + 30; }
    return { x0, z0, x1, z1 };
}

function landColor(y) {
    const t = Math.max(0, Math.min(1, (y - Y_LO) / (Y_HI - Y_LO)));
    const q = Math.round(t * 23) / 23;
    const stops = [[46, 100, 58], [150, 165, 90], [214, 196, 150], [250, 250, 250]];
    const p = q * 3, i = Math.min(2, Math.floor(p)), u = p - i;
    const c = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * u));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
}
export const WATER_COLOR = '#3b7dd8';

/** Background rects for the crop, run-length merged per row. Returns {svg, w, h, scale}. */
export function mapLayer(map, crop, width = 760) {
    const wBlocks = crop.x1 - crop.x0, hBlocks = crop.z1 - crop.z0;
    const scale = Math.min(6, width / wBlocks);
    const c0 = Math.max(0, Math.floor((crop.x0 - map.x0) / map.cell)), c1 = Math.min(map.cols - 1, Math.ceil((crop.x1 - map.x0) / map.cell) - 1);
    const r0 = Math.max(0, Math.floor((crop.z0 - map.z0) / map.cell)), r1 = Math.min(map.rows - 1, Math.ceil((crop.z1 - map.z0) / map.cell) - 1);
    const parts = [];
    for (let r = r0; r <= r1; r++) {
        let c = c0;
        const colorAt = cc => (map.water[r][cc] === '1' ? WATER_COLOR : landColor(map.ground[r][cc]));
        while (c <= c1) {
            const col = colorAt(c);
            let e = c;
            while (e + 1 <= c1 && colorAt(e + 1) === col) e++;
            const x = (map.x0 + c * map.cell - crop.x0) * scale, y = (map.z0 + r * map.cell - crop.z0) * scale;
            parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1((e - c + 1) * map.cell * scale + 0.4)}" height="${f1(map.cell * scale + 0.4)}" fill="${col}"/>`);
            c = e + 1;
        }
    }
    return { svg: parts.join(''), w: Math.round(wBlocks * scale), h: Math.round(hBlocks * scale), scale };
}

export const pt = (crop, scale, x, z) => `${f1((x - crop.x0) * scale)},${f1((z - crop.z0) * scale)}`;
export const polyline = (crop, scale, samples) => samples.map(s => pt(crop, scale, s[1], s[3])).join(' ');

/** Split samples where the agent jumped more than `limit` blocks in one sample (respawn, teleport). */
export function trackSegments(samples, limit = 30) {
    const segs = [];
    let cur = [];
    for (let i = 0; i < samples.length; i++) {
        if (i && Math.hypot(samples[i][1] - samples[i - 1][1], samples[i][3] - samples[i - 1][3]) > limit) {
            if (cur.length) segs.push(cur);
            cur = [];
        }
        cur.push(samples[i]);
    }
    if (cur.length) segs.push(cur);
    return segs;
}

export function markerSvg(kind, px, py) {
    if (kind === 'death')
        return `<g class="mk" transform="translate(${px},${py})"><path d="M-6,-6L6,6M6,-6L-6,6" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M-6,-6L6,6M6,-6L-6,6" stroke="#c92a2a" stroke-width="2.5" stroke-linecap="round"/></g>`;
    if (kind === 'timeout')
        return `<g class="mk" transform="translate(${px},${py})"><circle r="7" fill="#fff" stroke="#222" stroke-width="1.5"/><path d="M0,-4V0L3,2" stroke="#222" stroke-width="1.8" fill="none" stroke-linecap="round"/></g>`;
    if (kind === 'claimed')
        return `<g class="mk" transform="translate(${px},${py})"><path d="M-7,-7H7V4H1L-3,8V4H-7Z" fill="#fff" stroke="#222" stroke-width="1.5"/><text y="2" text-anchor="middle" font-size="9" font-weight="700" fill="#c92a2a">!</text></g>`;
    if (kind === 'gaveup')
        return `<g class="mk" transform="translate(${px},${py})"><rect x="-6" y="-6" width="12" height="12" fill="#fff" stroke="#222" stroke-width="1.5"/><rect x="-3" y="-3" width="6" height="6" fill="#222"/></g>`;
    return `<g class="mk" transform="translate(${px},${py})"><path d="M0,-8L8,0L0,8L-8,0Z" fill="#ffd43b" stroke="#222" stroke-width="1.5"/></g>`;
}

export function startTargetSvg(crop, scale, task) {
    const out = [];
    if (task.start) {
        const [x, y] = pt(crop, scale, task.start.x, task.start.z).split(',');
        out.push(`<g transform="translate(${x},${y})"><circle r="7" fill="#fff" stroke="#111" stroke-width="2"/><text y="4" text-anchor="middle" font-size="10" font-weight="700" fill="#111">S</text></g>`);
    }
    if (task.target) {
        const [x, y] = pt(crop, scale, task.target.x, task.target.z).split(',');
        out.push(`<g transform="translate(${x},${y})"><circle r="7" fill="#fff" stroke="#111" stroke-width="2"/><circle r="3" fill="#111"/><text x="10" y="-8" font-size="10" font-weight="700" fill="#fff" stroke="#000" stroke-width="2.5" paint-order="stroke">T</text></g>`);
    }
    return out.join('');
}

export function lakeSvg(map, crop, scale, task) {
    return (task.lake || []).map(([x, z]) => {
        const [px, py] = pt(crop, scale, x - map.cell / 2, z - map.cell / 2).split(',');
        return `<rect x="${px}" y="${py}" width="${f1(map.cell * scale)}" height="${f1(map.cell * scale)}" fill="#ffe066" fill-opacity="0.45" stroke="#f08c00" stroke-width="1"/>`;
    }).join('');
}

/** Crop for one group: all drawn points. */
/** Distance from (x,z) to the segment a-b (a, b: {x, z}). */
function segDistance(x, z, a, b) {
    const dx = b.x - a.x, dz = b.z - a.z, L = dx * dx + dz * dz;
    const t = L ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L)) : 0;
    return Math.hypot(a.x + t * dx - x, a.z + t * dz - z);
}

export function groupGeometry(map, task, list) {
    const pts = [];
    // Crop to the task area: track points far off the route (a respawn at world spawn) are left out.
    const a = task && (task.start || task.far_point), b = task && (task.target || task.shore);
    const keep = (x, z) => !a || !b || segDistance(x, z, a, b) <= Math.max(300, Math.hypot(b.x - a.x, b.z - a.z) / 2);
    for (const r of list) {
        for (const s of r.samples) if (keep(s[1], s[3])) pts.push({ x: s[1], z: s[3] });
        if (r.back && Array.isArray(r.back.samples)) for (const s of r.back.samples) if (keep(s[1], s[3])) pts.push({ x: s[1], z: s[3] });
    }
    if (task && task.start) pts.push(task.start);
    if (task && task.target) pts.push(task.target);
    if (task) for (const [x, z] of task.lake || []) pts.push({ x, z });
    return cropOf(map, pts);
}

/** Height profile block (y against distance walked), returns {svg, h}. */
function profileSvg(list, width, top) {
    const H = 170, padL = 44, padR = 12, padT = 12, padB = 26;
    const series = list.map(r => ({ r, d: cumDist(r.samples), s: r.samples }));
    let dmax = 1, ymin = Infinity, ymax = -Infinity;
    for (const { d, s } of series) {
        dmax = Math.max(dmax, d[d.length - 1] || 0);
        for (const p of s) { ymin = Math.min(ymin, p[2]); ymax = Math.max(ymax, p[2]); }
    }
    if (!isFinite(ymin)) { ymin = 60; ymax = 80; }
    ymin = Math.floor(ymin / 10) * 10 - 5; ymax = Math.ceil(ymax / 10) * 10 + 5;
    const X = d => padL + (d / dmax) * (width - padL - padR);
    const Y = y => top + padT + (1 - (y - ymin) / (ymax - ymin)) * (H - padT - padB);
    const g = [`<rect x="0" y="${top}" width="${width}" height="${H}" class="panel"/>`];
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
        const y = ymin + ((ymax - ymin) * i) / ticks;
        g.push(`<line x1="${padL}" x2="${width - padR}" y1="${f1(Y(y))}" y2="${f1(Y(y))}" class="grid"/><text x="${padL - 5}" y="${f1(Y(y)) + 3}" text-anchor="end" class="axis">${Math.round(y)}</text>`);
        const dx = (dmax * i) / ticks;
        g.push(`<text x="${f1(X(dx))}" y="${top + H - 12}" text-anchor="middle" class="axis">${Math.round(dx)}</text>`);
    }
    if (ymin < 62 && ymax > 62) g.push(`<line x1="${padL}" x2="${width - padR}" y1="${f1(Y(62))}" y2="${f1(Y(62))}" stroke="${WATER_COLOR}" stroke-dasharray="2 3"/><text x="${width - padR}" y="${f1(Y(62)) - 3}" text-anchor="end" class="axis">sea level 62</text>`);
    g.push(`<text x="${width / 2}" y="${top + H - 1}" text-anchor="middle" class="axis">distance walked (blocks); vertical axis is y</text>`);
    for (const { r, d, s } of series) {
        const pts = s.map((p, i) => `${f1(X(d[i]))},${f1(Y(p[2]))}`).join(' ');
        g.push(`<polyline points="${pts}" fill="none" stroke="${colorOf(r.agent)}" stroke-width="1.8" stroke-opacity="0.85" data-agent="${esc(r.agent)}" data-run="${esc(r.run ?? '')}"/>`);
        for (const m of markersOf(r)) if (m.kind === 'death' && s[m.i]) g.push(`<circle cx="${f1(X(d[m.i]))}" cy="${f1(Y(s[m.i][2]))}" r="3.5" fill="#c92a2a" stroke="#fff"/>`);
    }
    return { svg: g.join(''), h: H };
}

const STYLE = '.bg{fill:#fff}.panel{fill:#f6f7f9}.txt{fill:#1b1e23;font:12px system-ui,sans-serif}.axis{fill:#4a5058;font:10px system-ui,sans-serif}.grid{stroke:#d5d9de;stroke-width:1}.title{fill:#1b1e23;font:600 14px system-ui,sans-serif}'
    + '@media (prefers-color-scheme:dark){.bg{fill:#14161a}.panel{fill:#1e2127}.txt{fill:#e6e8eb}.axis{fill:#a3a9b1}.grid{stroke:#343942}.title{fill:#e6e8eb}}';

/** Build the SVG for one group. */
export function buildTrackSvg(map, task, list, title) {
    const crop = groupGeometry(map, task, list);
    const width = 760, pad = 16;
    const layer = mapLayer(map, crop, width);
    const mapTop = 34;
    const body = [];
    body.push(`<g transform="translate(${pad},${mapTop})">`);
    body.push(`<g class="map">${layer.svg}</g>`);
    body.push(`<g class="lake">${lakeSvg(map, crop, layer.scale, task || {})}</g>`);
    for (const r of list) {
        const col = colorOf(r.agent);
        const base = 'fill="none" stroke-linejoin="round" stroke-linecap="round"';
        for (const seg of trackSegments(r.samples)) {
            const pts = polyline(crop, layer.scale, seg);
            body.push(`<polyline class="halo" points="${pts}" ${base} stroke="#fff" stroke-width="4" stroke-opacity="0.55"/>`);
            body.push(`<polyline class="track" data-agent="${esc(r.agent)}" data-run="${esc(r.run ?? '')}" points="${pts}" ${base} stroke="${col}" stroke-width="2" stroke-opacity="0.9"/>`);
        }
        if (r.back && Array.isArray(r.back.samples) && r.back.samples.length)
            for (const seg of trackSegments(r.back.samples))
                body.push(`<polyline class="back" data-agent="${esc(r.agent)}" data-run="${esc(r.run ?? '')}" points="${polyline(crop, layer.scale, seg)}" ${base} stroke="${col}" stroke-width="2" stroke-dasharray="6 4" stroke-opacity="0.9"/>`);
    }
    for (const r of list) for (const m of markersOf(r)) {
        const [px, py] = pt(crop, layer.scale, m.x, m.z).split(',');
        body.push(markerSvg(m.kind, px, py));
    }
    body.push(startTargetSvg(crop, layer.scale, task || {}));
    body.push(`<rect width="${layer.w}" height="${layer.h}" fill="none" stroke="#888"/></g>`);
    const legY = mapTop + layer.h + 8;
    const leg = [`<g transform="translate(${pad},${legY})">`];
    let lx = 0;
    for (const a of [...new Set(list.map(r => r.agent))]) {
        leg.push(`<line x1="${lx}" x2="${lx + 22}" y1="8" y2="8" stroke="${colorOf(a)}" stroke-width="3"/><text x="${lx + 28}" y="12" class="txt">${esc(a)} (${list.filter(r => r.agent === a).length} runs)</text>`);
        lx += 130;
    }
    leg.push(`<text x="${lx}" y="12" class="txt">S start, T target; dashed = return leg</text>`);
    leg.push(`<text x="0" y="30" class="txt">X died; square gave up; clock timed out; bubble said "arrived" elsewhere; diamond route hand-back</text></g>`);
    const profTop = legY + 46;
    const prof = profileSvg(list, layer.w, profTop);
    const height = profTop + prof.h + 12;
    const W = layer.w + pad * 2;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="${esc(title)}">
<style>${STYLE}</style>
<rect class="bg" width="${W}" height="${height}"/>
<text x="${pad}" y="22" class="title">${esc(title)}</text>
${body.join('\n')}
${leg.join('')}
<g transform="translate(${pad},0)">${prof.svg}</g>
</svg>
`;
}

export function parseArgs(argv) {
    const o = { dir: null, map: path.join(HERE, 'natural_map.json'), tasks: path.join(HERE, 'nav_tasks.json') };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--map') o.map = argv[++i];
        else if (argv[i] === '--tasks') o.tasks = argv[++i];
        else if (!o.dir) o.dir = argv[i];
    }
    return o;
}

export function writeTracks(dir, mapFile, tasksFile) {
    const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    const tasks = fs.existsSync(tasksFile) ? loadTasks(tasksFile) : {};
    const groups = groupRecords(loadRecords(dir));
    const outDir = path.join(dir, 'tracks');
    fs.mkdirSync(outDir, { recursive: true });
    const written = [];
    for (const [key, list] of groups) {
        const svg = buildTrackSvg(map, tasks[list[0].task], list, `${key}: tracks and height profile`);
        const file = path.join(outDir, `${key}.svg`);
        fs.writeFileSync(file, svg);
        written.push(file);
    }
    return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const o = parseArgs(process.argv.slice(2));
    if (!o.dir) { console.error('usage: node probe/nav_tracks.mjs <results dir> [--map map.json] [--tasks tasks.json]'); process.exit(2); }
    for (const f of writeTracks(o.dir, o.map, o.tasks)) console.log(f);
}
