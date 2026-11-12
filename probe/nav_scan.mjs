/**
 * Scan the natural world into probe/natural_map.json, then pick the navigation
 * tasks into probe/nav_tasks.json (see nav_pick.mjs).
 *
 *   node probe/nav_scan.mjs [--region 1536] [--force] [--pick-only]
 *   node probe/nav_scan.mjs --seed <seed> [--spawn x,z] [--dir <server dir>]
 *        [--port 25565] [--region 2560] --out probe/long_map.json
 *
 * With --out the map is written there and no tasks are picked. --seed starts a
 * server in --dir (default: a folder under the system temp dir) instead of the
 * probe's natural world. --spawn x,z centres the region on a point other than
 * the world spawn (a rejoining player spawns where it left).
 *
 * Needs MC_TEST_SERVER_JAR / Java (same as run.mjs). Idempotent: an existing map
 * with the same seed and region is reused without starting a server.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import Vec3 from 'vec3';
import { startServer } from './server.mjs';
import { join, quit } from './controller.mjs';
import { pickTasks } from './nav_pick.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MAP_FILE = path.join(here, 'natural_map.json');
const TASKS_FILE = path.join(here, 'nav_tasks.json');
const arg = (name, fallback = null) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : fallback;
};
const flag = name => process.argv.includes(`--${name}`);

const CELL = 4;
const STEP = 192;
const HALF = 96;
const MIN_Y = -64;
const TOP_Y = 319;
const MAX_Y = 319;

const isAir = block => /^(air|cave_air|void_air)$/.test(block.name);
const isPlant = block => block.boundingBox !== 'block' && block.name !== 'water';
const isWood = block => /(_leaves|_log|_wood)$/.test(block.name);

/** Same water/ground rules as world_setup.mjs readColumn, plus the topmost non-air block. */
function readCell(bot, x, z) {
    let water = null, ground = null, top = null;
    for (let y = TOP_Y; y >= MIN_Y; y--) {
        const block = bot.blockAt(new Vec3(x, y, z), false);
        if (!block) throw new Error(`chunk at ${x},${z} not loaded (y=${y})`);
        if (top === null && !isAir(block)) top = y;
        if (y <= MAX_Y) {
            if (water === null && !isAir(block) && !isPlant(block) && !isWood(block)) water = block.name === 'water';
            if (ground === null && !isPlant(block) && !isWood(block)) ground = y;
        }
        if (water !== null && ground !== null && top !== null) break;
    }
    return { water: water === true, ground, top };
}

async function waitForArea(bot, cx, cz, radius, timeoutMs = 120000) {
    const probes = [];
    for (const dx of [-radius, 0, radius])
        for (const dz of [-radius, 0, radius]) probes.push(new Vec3(cx + dx, 100, cz + dz));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (probes.every(p => bot.blockAt(p, false))) return;
        await sleep(500);
    }
    throw new Error(`chunks around ${cx},${cz} did not load`);
}

async function scan(world, region, opts = {}) {
    const port = opts.port ?? 25565;
    const x0 = Math.floor(((opts.spawn?.x ?? world.spawn.x) - region / 2) / 16) * 16;
    const z0 = Math.floor(((opts.spawn?.z ?? world.spawn.z) - region / 2) / 16) * 16;
    const cols = region / CELL;
    const rows = cols;
    const water = Array.from({ length: rows }, () => new Array(cols).fill('0'));
    const ground = Array.from({ length: rows }, () => new Array(cols).fill(0));
    const top = Array.from({ length: rows }, () => new Array(cols).fill(0));

    const cfg = opts.dir ? { dir: opts.dir, view_distance: 16 } : world.worlds.natural;
    if (opts.dir) mkdirSync(opts.dir, { recursive: true });
    const server = await startServer(cfg.dir, {
        seed: opts.seed ?? world.seed, levelType: cfg.level_type, viewDistance: cfg.view_distance, port,
    });
    let bot;
    try {
        bot = await join({ port });
        server.command('gamemode spectator Probe');
        const n = Math.ceil(region / STEP);
        for (let pi = 0; pi < n; pi++) {
            for (let pj = 0; pj < n; pj++) {
                const cx = x0 + HALF + pj * STEP, cz = z0 + HALF + pi * STEP;
                server.command(`tp Probe ${cx} ${TOP_Y} ${cz}`);
                await sleep(500);
                await waitForArea(bot, cx, cz, HALF);
                const colLo = Math.floor((cx - HALF - x0) / CELL);
                const colHi = Math.min(cols, Math.floor((cx + HALF - x0) / CELL));
                const rowLo = Math.floor((cz - HALF - z0) / CELL);
                const rowHi = Math.min(rows, Math.floor((cz + HALF - z0) / CELL));
                for (let r = rowLo; r < rowHi; r++) {
                    for (let c = colLo; c < colHi; c++) {
                        const cell = readCell(bot, x0 + CELL * c + 1, z0 + CELL * r + 1);
                        water[r][c] = cell.water ? '1' : '0';
                        ground[r][c] = cell.ground;
                        top[r][c] = cell.top;
                    }
                }
                console.log(`scanned point ${pi * n + pj + 1}/${n * n} at ${cx},${cz}`);
            }
        }
    } finally {
        if (bot) quit(bot);
        await server.stop();
    }
    return { seed: opts.seed ?? world.seed, x0, z0, cell: CELL, cols, rows, water: water.map(r => r.join('')), ground, top };
}

async function main() {
    const world = JSON.parse(readFileSync(path.join(here, 'world.json'), 'utf8'));
    const seed = arg('seed');
    const outFile = arg('out');
    if (seed || outFile) {
        if (!seed) throw new Error('--out needs --seed');
        const spawnArg = arg('spawn');
        let spawn;
        if (spawnArg) {
            const [x, z] = spawnArg.split(',').map(Number);
            if (!Number.isFinite(x) || !Number.isFinite(z)) throw new Error('--spawn expects x,z');
            spawn = { x, z };
        }
        const dir = arg('dir', path.join(os.tmpdir(), 'probe-scan', String(seed)));
        const map = await scan(world, Number(arg('region', '2560')), { seed: String(seed), spawn, dir, port: Number(arg('port', '25565')) });
        const out = path.resolve(outFile ?? path.join(here, 'long_map.json'));
        writeFileSync(out, JSON.stringify(map));
        console.log(`wrote ${out}`);
        return;
    }
    const region = Number(arg('region', '1536'));
    let map = null;
    if (existsSync(MAP_FILE)) {
        const old = JSON.parse(readFileSync(MAP_FILE, 'utf8'));
        if (String(old.seed) === String(world.seed) && old.cols * CELL === region) map = old;
    }
    if (!map || flag('force')) {
        if (flag('pick-only')) throw new Error('--pick-only needs an existing natural_map.json for this region');
        map = await scan(world, region);
        writeFileSync(MAP_FILE, JSON.stringify(map));
        console.log(`wrote ${MAP_FILE}`);
    } else {
        console.log('natural_map.json is current; skipping the scan');
    }
    const picked = pickTasks(map, world.spawn);
    writeFileSync(TASKS_FILE, JSON.stringify(picked, null, 2) + '\n');
    console.log(`wrote ${TASKS_FILE}: ${picked.tasks.map(t => t.id).join(', ')}; missing: ${picked.missing.join(', ') || 'none'}`);
    console.log(JSON.stringify(picked.candidates));
    if (picked.missing.length && region < 2560) console.log('classes missing: rerun with --region 2560');
}

main().catch(e => { console.error(e); process.exit(1); });
