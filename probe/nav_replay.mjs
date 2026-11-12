// Replay pages: one self-contained HTML per task (and variant) from a nav results directory.
//   node probe/nav_replay.mjs <results dir> [--map map.json] [--tasks tasks.json]
// Inline SVG and script only, no external resources.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    loadRecords, groupRecords, loadTasks, groupGeometry, mapLayer, polyline, pt, markersOf, markerSvg,
    startTargetSvg, lakeSvg, colorOf, parseArgs,
} from './nav_tracks.mjs';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** "!command(args)" strings the model issued, in order, taken from the record's log tail. */
export function commandsOf(rec) {
    const out = [];
    for (const line of rec.mindcraft_tail || []) {
        const m = /parsed command:\s*\{\s*commandName:\s*'(![^']+)'(?:,\s*args:\s*\[(.*)\])?/.exec(line);
        if (m) out.push(`${m[1]}(${(m[2] || '').trim()})`);
    }
    if (!out.length) {
        for (const line of rec.mindcraft_tail || []) {
            const m = /Generated response:\s*(![A-Za-z_]+\(.*?\))/.exec(line);
            if (m) out.push(m[1]);
        }
    }
    return out;
}

/** Timed track for a record: outbound samples, then the return leg (time-shifted after the outbound). */
export function timedTrack(rec) {
    const pts = rec.samples.map(s => ({ t: s[0], x: s[1], y: s[2], z: s[3] }));
    if (rec.back && Array.isArray(rec.back.samples) && rec.back.samples.length) {
        const end = pts.length ? pts[pts.length - 1].t : 0;
        const first = rec.back.samples[0][0];
        const off = first < end ? end - first + 1 : 0;
        for (const s of rec.back.samples) pts.push({ t: s[0] + off, x: s[1], y: s[2], z: s[3], back: true });
    }
    return pts;
}

/** Timed events ([t, label]) from the record's `events`, the return leg shifted like timedTrack. */
export function timedEvents(rec) {
    const label = e => (e[1] === 'command' ? String(e[2]) : `[${e[1]}] ${String(e[2] ?? '')}`);
    const out = (rec.events || []).map(e => [e[0], label(e)]);
    if (rec.back && Array.isArray(rec.back.events) && rec.back.events.length && rec.samples.length && rec.back.samples?.length) {
        const end = rec.samples[rec.samples.length - 1][0];
        const first = rec.back.samples[0][0];
        const off = first < end ? end - first + 1 : 0;
        for (const e of rec.back.events) out.push([e[0] + off, `(return) ${label(e)}`]);
    }
    return out.sort((a, b) => a[0] - b[0]);
}

export function buildReplayHtml(map, task, list, title) {
    const crop = groupGeometry(map, task, list);
    const layer = mapLayer(map, crop, 900);
    const runs = list.map(r => ({
        agent: r.agent, run: r.run ?? '', color: colorOf(r.agent),
        pts: timedTrack(r).map(p => ({ t: p.t, x: +((p.x - crop.x0) * layer.scale).toFixed(1), z: +((p.z - crop.z0) * layer.scale).toFixed(1), y: p.y, back: !!p.back })),
        commands: commandsOf(r),
        timed: timedEvents(r),
        end: r.metrics && r.metrics.end,
        markers: markersOf(r).map(m => ({ kind: m.kind, i: m.i, x: +((m.x - crop.x0) * layer.scale).toFixed(1), z: +((m.z - crop.z0) * layer.scale).toFixed(1) })),
    }));
    const tracks = list.map((r, i) => {
        const col = colorOf(r.agent);
        const base = 'fill="none" stroke-linejoin="round" stroke-linecap="round"';
        let s = `<polyline points="${polyline(crop, layer.scale, r.samples)}" ${base} stroke="${col}" stroke-width="1.5" stroke-opacity="0.35"/>`;
        if (r.back && Array.isArray(r.back.samples) && r.back.samples.length)
            s += `<polyline points="${polyline(crop, layer.scale, r.back.samples)}" ${base} stroke="${col}" stroke-width="1.5" stroke-opacity="0.35" stroke-dasharray="6 4"/>`;
        s += `<polyline id="done${i}" points="" ${base} stroke="${col}" stroke-width="2.5"/>`;
        return s;
    }).join('');
    const mk = list.flatMap((r, i) => markersOf(r).map((m, j) => `<g id="mk${i}_${j}" style="display:none">${markerSvg(m.kind, pt(crop, layer.scale, m.x, m.z).split(',')[0], pt(crop, layer.scale, m.x, m.z).split(',')[1])}</g>`)).join('');
    const dots = list.map((r, i) => `<g id="dot${i}"><circle r="7" fill="${colorOf(r.agent)}" stroke="#fff" stroke-width="2"/><text y="-10" text-anchor="middle" class="lab">${esc(r.agent[0])}${esc(r.run ?? '')}</text></g>`).join('');
    const legend = [...new Set(list.map(r => r.agent))].map(a => `<span class="sw" style="background:${colorOf(a)}"></span>${esc(a)}`).join(' &nbsp; ');
    const data = JSON.stringify({ runs }).replace(/</g, '\\u003c');
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--bg:#fff;--fg:#1b1e23;--mut:#5b626b;--panel:#f1f3f5;--bd:#ccd1d6}
@media (prefers-color-scheme:dark){:root{--bg:#14161a;--fg:#e6e8eb;--mut:#a3a9b1;--panel:#1e2127;--bd:#3a3f47}}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:14px system-ui,sans-serif}
h1{font-size:16px;margin:0 0 8px}
.bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:8px 0}
button,select,input{font:inherit;color:var(--fg);background:var(--panel);border:1px solid var(--bd);border-radius:4px;padding:3px 10px}
.sw{display:inline-block;width:18px;height:4px;vertical-align:middle;margin-right:4px}
.lab{font:700 10px system-ui,sans-serif;fill:#fff;stroke:#000;stroke-width:2.5px;paint-order:stroke}
svg.map{max-width:100%;height:auto;border:1px solid var(--bd)}
#cmds{background:var(--panel);border:1px solid var(--bd);border-radius:4px;padding:8px 10px;font:13px ui-monospace,Consolas,monospace;line-height:1.6}
#cmds div{white-space:pre-wrap;word-break:break-all}
.note{color:var(--mut);font-size:12px;margin-top:6px}
#slider{flex:1;min-width:200px}
</style></head><body>
<h1>${esc(title)}</h1>
<div class="bar"><button id="play">Play</button>
<label>Speed <select id="speed"><option>1</option><option>2</option><option selected>5</option><option>10</option><option>20</option></select>x</label>
<input id="slider" type="range" min="0" max="1000" value="0"><span id="clock">0 s</span><span>${legend}</span></div>
<svg class="map" viewBox="0 0 ${layer.w} ${layer.h}" width="${layer.w}" height="${layer.h}" role="img" aria-label="${esc(title)}">
<g>${layer.svg}</g><g>${lakeSvg(map, crop, layer.scale, task || {})}</g><g>${tracks}</g><g>${mk}</g><g>${startTargetSvg(crop, layer.scale, task || {})}</g><g>${dots}</g></svg>
<div id="cmds" aria-live="polite"></div>
<div class="note">Command lines show the latest command or event each agent's model issued at that moment (timed from the run's event log). Older records without an event log show their commands in order, spread evenly over the run. Markers: x died, square gave up, clock timed out, bubble said "arrived" elsewhere, diamond route hand-back.</div>
<script>
const D = ${data};
const runs = D.runs;
const tmax = Math.max(1, ...runs.map(r => r.pts.length ? r.pts[r.pts.length - 1].t : 0));
let t = 0, playing = false, last = 0;
const $ = id => document.getElementById(id);
function at(r, tt) {
  const p = r.pts; if (!p.length) return null;
  if (tt <= p[0].t) return { x: p[0].x, z: p[0].z, i: 0 };
  for (let i = 1; i < p.length; i++) if (tt <= p[i].t) {
    const a = p[i - 1], b = p[i], u = (tt - a.t) / Math.max(1e-6, b.t - a.t);
    const jump = Math.hypot(b.x - a.x, b.z - a.z) > 300;
    return jump ? { x: a.x, z: a.z, i: i - 1 } : { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u, i: i - 1 };
  }
  const e = p[p.length - 1]; return { x: e.x, z: e.z, i: p.length - 1 };
}
function draw() {
  const lines = [];
  runs.forEach((r, k) => {
    const q = at(r, t); if (!q) return;
    $('dot' + k).setAttribute('transform', 'translate(' + q.x + ',' + q.z + ')');
    const done = r.pts.slice(0, q.i + 1).map(p => p.x + ',' + p.z); done.push(q.x + ',' + q.z);
    $('done' + k).setAttribute('points', done.join(' '));
    r.markers.forEach((m, j) => { const g = $('mk' + k + '_' + j); if (g) g.style.display = q.i >= m.i && (m.i < r.pts.length - 1 || t >= r.pts[r.pts.length - 1].t) ? '' : 'none'; });
    const end = r.pts[r.pts.length - 1].t, f = end ? Math.min(1, t / end) : 1;
    let cmd;
    if (r.timed.length) {
      let last = null; for (const e of r.timed) { if (e[0] <= t) last = e; else break; }
      cmd = last ? last[1] + ' (at ' + Math.round(last[0]) + ' s)' : '(waiting for the first command)';
    } else {
      const n = r.commands.length;
      cmd = n ? r.commands[Math.min(n - 1, Math.floor(f * n))] : '(no command recorded)';
    }
    lines.push('<div style="color:' + r.color + '">' + r.agent + ' #' + r.run + ' (' + Math.round(Math.min(t, end)) + ' s' + (t >= end ? ', ' + (r.end || 'ended') : '') + '): ' + cmd.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</div>');
  });
  $('cmds').innerHTML = lines.join('');
  $('clock').textContent = Math.round(t) + ' / ' + Math.round(tmax) + ' s';
  $('slider').value = Math.round(t / tmax * 1000);
}
function tick(ts) {
  if (!playing) return;
  if (last) t += (ts - last) / 1000 * Number($('speed').value);
  last = ts;
  if (t >= tmax) { t = tmax; playing = false; $('play').textContent = 'Play'; }
  draw();
  if (playing) requestAnimationFrame(tick);
}
$('play').onclick = () => {
  if (!playing) { if (t >= tmax) t = 0; playing = true; last = 0; $('play').textContent = 'Pause'; requestAnimationFrame(tick); }
  else { playing = false; $('play').textContent = 'Play'; }
};
$('slider').oninput = e => { t = Number(e.target.value) / 1000 * tmax; draw(); };
draw();
</script></body></html>
`;
}

export function writeReplays(dir, mapFile, tasksFile) {
    const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    const tasks = fs.existsSync(tasksFile) ? loadTasks(tasksFile) : {};
    const outDir = path.join(dir, 'replay');
    fs.mkdirSync(outDir, { recursive: true });
    const written = [];
    for (const [key, list] of groupRecords(loadRecords(dir))) {
        const file = path.join(outDir, `${key}.html`);
        fs.writeFileSync(file, buildReplayHtml(map, tasks[list[0].task], list, `${key}: replay`));
        written.push(file);
    }
    return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const o = parseArgs(process.argv.slice(2));
    if (!o.dir) { console.error('usage: node probe/nav_replay.mjs <results dir> [--map map.json] [--tasks tasks.json]'); process.exit(2); }
    for (const f of writeReplays(o.dir, o.map, o.tasks)) console.log(f);
}
