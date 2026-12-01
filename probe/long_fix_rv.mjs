// Post-run correction for RV records run before the runner computed these itself (run.mjs, nav_run.rvMetrics, 2026-11-13); kept for old records. Usage: node probe/long_fix_rv.mjs <results dir>.
// Post-run correction: reached_ravine was measured against the
// ravine's centroid (865,-1015); the RV route crosses it at (841,-1019). Recompute from the track
// (segments between 5-s samples) within 20 blocks of the crossing point.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const P = { x: 841, z: -1019 }, R = 20;
const segDist = (a, b) => {
    const dx = b[1] - a[1], dz = b[3] - a[3], L = dx * dx + dz * dz;
    const t = L ? Math.max(0, Math.min(1, ((P.x - a[1]) * dx + (P.z - a[3]) * dz) / L)) : 0;
    return Math.hypot(a[1] + t * dx - P.x, a[3] + t * dz - P.z);
};
for (const f of readdirSync(dir).filter(n => /^RV-.*\.json$/.test(n))) {
    const file = path.join(dir, f), r = JSON.parse(readFileSync(file, 'utf8'));
    if (!r.metrics || !Array.isArray(r.samples)) continue;
    let reached = false;
    for (let i = 1; i < r.samples.length && !reached; i++) {
        const a = r.samples[i - 1], b = r.samples[i];
        if (Math.hypot(b[1] - a[1], b[3] - a[3]) > 60) continue; // respawn / teleport
        if (segDist(a, b) <= R) reached = true;
    }
    if (r.samples.length === 1) reached = segDist(r.samples[0], r.samples[0]) <= R;
    // A fall-death at the crossing is a fall, even when the 1-s samples missed the low point.
    const fallDeath = (r.events || []).some(e => e[1] === 'death' && /fell from a high place/i.test(String(e[2]))
        && Number.isFinite(e[3]) && Math.hypot(e[3] - P.x, e[5] - P.z) <= 30);
    if (fallDeath && !r.metrics.fell) {
        r.metrics.fell = true;
        r.metrics.fell_note = 'recomputed post-run: died falling at the ravine crossing (death event)';
        reached = true;
        console.log(f, 'fell -> true (fall death at the crossing)');
    }
    const before = r.metrics.reached_ravine;
    r.metrics.reached_ravine = reached;
    r.metrics.reached_ravine_note = 'recomputed post-run against the route crossing (841,-1019), radius 20';
    writeFileSync(file, JSON.stringify(r, null, 2) + '\n');
    console.log(f, 'reached_ravine', before, '->', reached);
}
