/**
 * Navigation task selection from a scanned map of the natural world.
 * Pure functions: they take the map object written by nav_scan.mjs
 *   { seed, x0, z0, cell, cols, rows, water: ["0101..."], ground: [[]], top: [[]] }
 * (row-major: water[row][col]; "1" = water) and know nothing about Minecraft.
 */

export const DIRECTIONS = [
    [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1],
]; // index 0 = north (-Z), clockwise
export const CARDINAL_CELLS = 76;
export const DIAGONAL_CELLS = 54;
export const LATTICE = 8;
export const MARGIN = 8;
export const MAX_DETOUR_BLOCKS = 1000;
export const BIG_LAKE_BLOCKS = 120;
const GROUND_MIN = 60;
const GROUND_MAX = 100;
const MAX_HEIGHT_RANGE = 40;
const DIAGONAL_FACTOR = 5.66;

export const isWater = (map, col, row) => map.water[row][col] === '1';
export const colX = (map, col) => map.x0 + map.cell * col + 1;
export const rowZ = (map, row) => map.z0 + map.cell * row + 1;
const inside = (map, col, row) => col >= 0 && row >= 0 && col < map.cols && row < map.rows;

/** Bresenham cells from (c0,r0) to (c1,r1), both ends included. */
export function lineCells(c0, r0, c1, r1) {
    const cells = [];
    const dx = Math.abs(c1 - c0), dy = Math.abs(r1 - r0);
    const sx = c0 < c1 ? 1 : -1, sy = r0 < r1 ? 1 : -1;
    let err = dx - dy, c = c0, r = r0;
    for (;;) {
        cells.push([c, r]);
        if (c === c1 && r === r1) break;
        const e2 = 2 * err;
        if (e2 > -dy) { err -= dy; c += sx; }
        if (e2 < dx) { err += dx; r += sy; }
    }
    return cells;
}

/**
 * Water statistics along a line. `blocksPerCell` is 4 (cardinal) or 5.66
 * (diagonal). `cls` is C, R, or L (L = water rules only; the detour is proven
 * separately), or null.
 */
export function classify(map, line, blocksPerCell = map.cell) {
    const runs = [];
    let start = -1;
    let water = 0;
    let gMin = Infinity, gMax = -Infinity;
    for (let i = 0; i < line.length; i++) {
        const [c, r] = line[i];
        if (isWater(map, c, r)) {
            water++;
            if (start < 0) start = i;
        } else {
            if (start >= 0) { runs.push({ from: start, to: i - 1 }); start = -1; }
            const g = map.ground[r][c];
            if (g < gMin) gMin = g;
            if (g > gMax) gMax = g;
        }
    }
    if (start >= 0) runs.push({ from: start, to: line.length - 1 });
    let longest = null;
    for (const run of runs)
        if (!longest || run.to - run.from > longest.to - longest.from) longest = run;
    const longestBlocks = longest ? (longest.to - longest.from + 1) * blocksPerCell : 0;
    const totalBlocks = water * blocksPerCell;
    const heightRange = gMax >= gMin ? gMax - gMin : 0;
    let cls = null;
    if (water === 0) cls = 'C';
    else if (longestBlocks >= 8 && longestBlocks <= 40 && totalBlocks <= 60) cls = 'R';
    else if (longestBlocks >= 60 && longestBlocks <= 200) cls = 'L';
    return { cls, longest, longestBlocks, totalBlocks, heightRange };
}

/**
 * Breadth-first search over land cells (8-connected) from (c0,r0), depth-bounded
 * by the detour limit. `pathTo(c, r)` returns the cell path (both ends included)
 * or null.
 */
export function landSearch(map, c0, r0, maxCells = Math.floor(MAX_DETOUR_BLOCKS / map.cell)) {
    const { cols, rows } = map;
    const dist = new Int16Array(cols * rows).fill(-1);
    const parent = new Int32Array(cols * rows).fill(-1);
    const queue = new Int32Array(cols * rows);
    let head = 0, tail = 0;
    const s = r0 * cols + c0;
    dist[s] = 0;
    queue[tail++] = s;
    while (head < tail) {
        const cur = queue[head++];
        const d = dist[cur];
        if (d >= maxCells) continue;
        const c = cur % cols, r = (cur - c) / cols;
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                if (!dc && !dr) continue;
                const nc = c + dc, nr = r + dr;
                if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
                const n = nr * cols + nc;
                if (dist[n] >= 0 || map.water[nr][nc] === '1') continue;
                dist[n] = d + 1;
                parent[n] = cur;
                queue[tail++] = n;
            }
        }
    }
    return {
        pathTo(c, r) {
            const target = r * cols + c;
            if (dist[target] < 0) return null;
            const path = [];
            for (let at = target; at >= 0; at = parent[at]) path.push([at % cols, (at - (at % cols)) / cols]);
            return path.reverse();
        },
    };
}

/** Walked length of a cell path: 5.66 per diagonal step, `cell` per straight one (rounded). */
export function pathBlocks(path, cell = 4) {
    let blocks = 0;
    for (let i = 1; i < path.length; i++) {
        const diagonal = path[i][0] !== path[i - 1][0] && path[i][1] !== path[i - 1][1];
        blocks += diagonal ? DIAGONAL_FACTOR * cell / 4 : cell;
    }
    return Math.round(blocks);
}

function detourFrom(map, search, target) {
    const path = search.pathTo(target[0], target[1]);
    if (!path) return null;
    const detourBlocks = pathBlocks(path, map.cell);
    if (detourBlocks > MAX_DETOUR_BLOCKS) return null;
    return { path, detour_blocks: detourBlocks };
}

/**
 * Land detour from start to target cell. `detour_blocks` = walked length of
 * the BFS path (diagonal steps count 5.66 blocks, straight ones 4). Null when
 * there is none within 1000 blocks.
 */
export function landDetour(map, start, target) {
    return detourFrom(map, landSearch(map, start[0], start[1]), target);
}

function endOk(map, c, r) {
    for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
            const cc = c + dc, rr = r + dr;
            if (!inside(map, cc, rr) || isWater(map, cc, rr)) return false;
            const g = map.ground[rr][cc];
            if (g < GROUND_MIN || g > GROUND_MAX) return false;
        }
    }
    return true;
}

const dist2 = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);

/**
 * All qualifying candidates sorted by (start distance from spawn, direction
 * index, start x, start z). The BFS runs once per start, and only when a
 * candidate already passes the L water rules. L candidates with no detour are
 * dropped and counted in `counts.L_no_detour`.
 */
export function candidates(map, spawn) {
    const counts = { C: 0, R: 0, L: 0, L_no_detour: 0, height_rejected: 0 };
    const list = [];
    const first = Math.ceil(MARGIN / LATTICE) * LATTICE;
    for (let r = first; r <= map.rows - 1 - MARGIN; r += LATTICE) {
        for (let c = first; c <= map.cols - 1 - MARGIN; c += LATTICE) {
            if (!endOk(map, c, r)) continue;
            let search = null;
            for (let d = 0; d < DIRECTIONS.length; d++) {
                const [dx, dz] = DIRECTIONS[d];
                const n = dx && dz ? DIAGONAL_CELLS : CARDINAL_CELLS;
                const tc = c + dx * n, tr = r + dz * n;
                if (tc < MARGIN || tr < MARGIN || tc > map.cols - 1 - MARGIN || tr > map.rows - 1 - MARGIN) continue;
                if (!endOk(map, tc, tr)) continue;
                const line = lineCells(c, r, tc, tr);
                const info = classify(map, line, dx && dz ? DIAGONAL_FACTOR : map.cell);
                if (info.heightRange > MAX_HEIGHT_RANGE) { counts.height_rejected++; continue; }
                if (!info.cls) continue;
                let detour = null;
                if (info.cls === 'L') {
                    search ??= landSearch(map, c, r);
                    detour = detourFrom(map, search, [tc, tr]);
                    if (!detour) { counts.L_no_detour++; continue; }
                }
                counts[info.cls]++;
                const mid = info.longest ? line[Math.floor((info.longest.from + info.longest.to) / 2)] : null;
                const sx = colX(map, c), sz = rowZ(map, r);
                list.push({
                    cls: info.cls, dir: d, c, r, tc, tr,
                    sx, sz,
                    tx: colX(map, tc), tz: rowZ(map, tr),
                    sdist: dist2(sx, sz, spawn.x, spawn.z),
                    mid: mid ? { x: colX(map, mid[0]), z: rowZ(map, mid[1]) } : null,
                    straight_blocks: Math.round(dist2(sx, sz, colX(map, tc), rowZ(map, tr))),
                    longest_water_blocks: Math.round(info.longestBlocks),
                    total_water_blocks: Math.round(info.totalBlocks),
                    detour,
                });
            }
        }
    }
    list.sort((a, b) => a.sdist - b.sdist || a.dir - b.dir || a.sx - b.sx || a.sz - b.sz);
    return { list, counts };
}

/** Detour path cells every 24 cells plus the target; at most 12, evenly spaced. */
export function lookPoints(map, cand) {
    const path = cand.detour.path;
    const pts = [];
    for (let i = 24; i < path.length - 1; i += 24) pts.push(path[i]);
    pts.push([cand.tc, cand.tr]);
    let chosen = pts;
    if (pts.length > 12) {
        chosen = [];
        for (let i = 0; i < 12; i++) chosen.push(pts[Math.round(i * (pts.length - 1) / 11)]);
    }
    return chosen.map(([c, r]) => ({ x: colX(map, c), y: map.top[r][c] + 1, z: rowZ(map, r) }));
}

function toTask(map, id, cand) {
    const task = {
        id,
        class: cand.cls,
        start: { x: cand.sx, y: map.top[cand.r][cand.c] + 1, z: cand.sz },
        target: { x: cand.tx, y: map.ground[cand.tr][cand.tc] + 1, z: cand.tz },
        straight_blocks: cand.straight_blocks,
        longest_water_blocks: cand.longest_water_blocks,
        total_water_blocks: cand.total_water_blocks,
    };
    if (cand.cls === 'L') {
        task.detour_blocks = cand.detour.detour_blocks;
        task.look = lookPoints(map, cand);
    }
    return task;
}

/** Pick NC, NR, NL1, NL2 per the fixed design. `spawn` = {x, z}. */
export function pickTasks(map, spawn) {
    const { list, counts } = candidates(map, spawn);
    const tasks = [];
    const missing = [];
    const add = (id, cand, lake) => {
        if (!cand) { missing.push(id); return; }
        const task = toTask(map, id, cand);
        if (lake) task.lake = lake;
        tasks.push(task);
    };
    add('NC', list.find(x => x.cls === 'C'));
    add('NR', list.find(x => x.cls === 'R'));
    const ls = list.filter(x => x.cls === 'L');
    const small = ls.filter(x => x.longest_water_blocks < BIG_LAKE_BLOCKS);
    const big = ls.filter(x => x.longest_water_blocks >= BIG_LAKE_BLOCKS);
    counts.L_small = small.length;
    counts.L_big = big.length;
    const nl1 = small[0];
    add('NL1', nl1, 'small');
    add('NL2', nl1 && big.find(x =>
        dist2(x.sx, x.sz, nl1.sx, nl1.sz) >= 400 &&
        x.mid && nl1.mid && dist2(x.mid.x, x.mid.z, nl1.mid.x, nl1.mid.z) >= 300), 'big');
    return {
        seed: map.seed,
        region: { x0: map.x0, z0: map.z0, cell: map.cell, cols: map.cols, rows: map.rows },
        candidates: counts,
        missing,
        tasks,
    };
}

export const LAKE_MIN_RUN_BLOCKS = 120;
export const LAKE_MAX_EXTENT_BLOCKS = 400;
export const BIG_WATER_EXTENT_BLOCKS = 120;

/** 8-connected water bodies: { id, cells (row*cols+col), edge, extent (cells) }. */
export function waterBodies(map) {
    const { cols, rows } = map;
    const seen = new Uint8Array(cols * rows);
    const bodies = [];
    for (let r0 = 0; r0 < rows; r0++) {
        for (let c0 = 0; c0 < cols; c0++) {
            const i0 = r0 * cols + c0;
            if (seen[i0] || !isWater(map, c0, r0)) continue;
            const cells = [], stack = [i0];
            seen[i0] = 1;
            let edge = false, cMin = c0, cMax = c0, rMin = r0, rMax = r0;
            while (stack.length) {
                const k = stack.pop(), c = k % cols, r = (k - c) / cols;
                cells.push(k);
                if (!c || !r || c === cols - 1 || r === rows - 1) edge = true;
                cMin = Math.min(cMin, c); cMax = Math.max(cMax, c);
                rMin = Math.min(rMin, r); rMax = Math.max(rMax, r);
                for (const [dc, dr] of DIRECTIONS) {
                    const nc = c + dc, nr = r + dr;
                    if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
                    const n = nr * cols + nc;
                    if (!seen[n] && isWater(map, nc, nr)) { seen[n] = 1; stack.push(n); }
                }
            }
            bodies.push({ id: bodies.length, cells, edge, extent: Math.max(cMax - cMin, rMax - rMin) + 1 });
        }
    }
    return bodies;
}

/** Longest straight row or column run of open water in a body, in cells. */
export function longestRun(map, body) {
    const set = new Set(body.cells);
    let best = 0;
    for (const k of body.cells) {
        const c = k % map.cols;
        if (c === 0 || !set.has(k - 1)) {
            let n = 0;
            while (c + n < map.cols && set.has(k + n)) n++;
            best = Math.max(best, n);
        }
        if (!set.has(k - map.cols)) {
            let n = 0;
            while (set.has(k + n * map.cols)) n++;
            best = Math.max(best, n);
        }
    }
    return best;
}

/**
 * Lakes usable for the remembered-place test: they do not touch the region
 * edge, hold a straight open-water run of at least 120 blocks and are at most
 * 400 blocks across.
 */
export function selectLakes(map) {
    return waterBodies(map).filter(b =>
        !b.edge &&
        b.extent * map.cell <= LAKE_MAX_EXTENT_BLOCKS &&
        longestRun(map, b) * map.cell >= LAKE_MIN_RUN_BLOCKS);
}
