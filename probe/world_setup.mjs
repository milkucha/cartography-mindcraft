/**
 * Build the probe fixtures once and write `probe/world.json` + `probe/truth.json`.
 *
 * Two worlds:
 * - natural (seed 0, spawn (-26, -2)): the existing save. N2's target clearing
 *   and the N3 stair corridor stay because truth.structures reads the corridor.
 * - flat (superflat): W1/W2/W3/P4 water boxes and the P4 hill.
 *
 * The ground truth is read from the live natural world with a Mineflayer bot
 * standing at the fixed spawn in spectator mode; it never comes from the
 * topography service.
 *
 * Idempotent: the flat water boxes and hill are re-filled on every run and the
 * truth is recomputed. Both servers are stopped before the script exits.
 */
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import mineflayer from 'mineflayer';
import Vec3 from 'vec3';
import { startServer } from './server.mjs';

const NATURAL_DIR = process.env.MC_TEST_WORLD_DIR || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Cartography-data/worlds/seed-0';
const FLAT_DIR = process.env.MC_TEST_FLAT_DIR || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Cartography-data/worlds/flat-1';
const SPAWN = { x: -26, y: 68, z: -2 };

/** Water boxes, carved 3 deep (y=-63..-61) into the flat grass at y=-61. */
const WATER = {
    W1: { x1: -200, x2: 200, z1: 58, z2: 62 },
    W2: { x1: 1940, x2: 2060, z1: 40, z2: 120 },
    W3: { x1: 3880, x2: 4160, z1: 60, z2: 200 },
    P4: { x1: 5960, x2: 6040, z1: 60, z2: 120 },
};

/** Ten stacked 61x61 squares, insetting 3 blocks per layer, top at y=-51. */
const HILL = { x: 6400, z: -250, baseY: -60, layers: 10, halfWidth: 30, inset: 3 };

const FILL_LIMIT = 32768;
const STRIP_Z = 20;

/** Inclusive integer ranges of at most `max` values. */
function spans(from, to, max) {
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    const size = Math.max(1, Math.floor(max));
    const out = [];
    for (let start = lo; start <= hi; start += size) out.push([start, Math.min(start + size - 1, hi)]);
    return out;
}

/**
 * `/fill` capped at 32768 blocks; each strip is force-loaded first and released
 * after. Strips are at most 20 blocks along z, so `forceload add` stays well
 * below its 256-chunk limit.
 */
function fillBox(server, x1, y1, z1, x2, y2, z2, block) {
    const height = Math.abs(y2 - y1) + 1;
    for (const [za, zb] of spans(z1, z2, STRIP_Z)) {
        const zSpan = zb - za + 1;
        const maxX = Math.max(1, Math.floor(FILL_LIMIT / (height * zSpan)));
        for (const [xa, xb] of spans(x1, x2, maxX)) {
            server.command(`forceload add ${xa} ${za} ${xb} ${zb}`);
            server.command(`fill ${xa} ${y1} ${za} ${xb} ${y2} ${zb} ${block}`);
            server.command(`forceload remove ${xa} ${za} ${xb} ${zb}`);
        }
    }
}

async function joinBot(timeoutMs = 60000) {
    const bot = mineflayer.createBot({
        host: '127.0.0.1',
        port: 25565,
        username: 'Probe',
        version: '1.20.1',
        auth: 'offline',
    });
    bot.on('error', (error) => console.error(`Probe bot error: ${error.message}`));
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Probe bot did not spawn')), timeoutMs);
        bot.once('spawn', () => { clearTimeout(timer); resolve(); });
        bot.once('kicked', (reason) => { clearTimeout(timer); reject(new Error(`Probe bot kicked: ${reason}`)); });
    });
    return bot;
}

async function waitForPosition(bot, target, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const p = bot.entity?.position;
        if (p && Math.hypot(p.x - target.x, p.z - target.z) <= 2) return;
        await sleep(250);
    }
    throw new Error(`Probe did not reach ${target.x},${target.z}`);
}

/** Poll corner/mid columns until the whole radius-64 square is client-side loaded. */
async function waitForArea(bot, centre, radius, timeoutMs = 90000) {
    const probes = [];
    for (const dx of [-radius, 0, radius])
        for (const dz of [-radius, 0, radius])
            probes.push(new Vec3(centre.x + dx, 100, centre.z + dz));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (probes.every(p => bot.blockAt(p, false))) return;
        await sleep(500);
    }
    throw new Error(`chunks around ${centre.x},${centre.z} did not load`);
}

const MAX_Y = 160;
const MIN_Y = -64;
const RADIUS = 64;

const isAir = block => /^(air|cave_air|void_air)$/.test(block.name);
// Water also has a non-block bounding box in minecraft-data, so it is not a plant.
const isPlant = block => block.boundingBox !== 'block' && block.name !== 'water';
const isWood = block => /(_leaves|_log|_wood)$/.test(block.name);

/**
 * Column rules from the probe design: scan down from y=160.
 * - water: the first non-air, non-plant, non-wood block is water.
 * - ground: the first full block that is not leaves/log/wood.
 * A water column's ground is therefore the block under the water.
 */
function readColumn(bot, x, z) {
    let water = null;
    let ground = null;
    for (let y = MAX_Y; y >= MIN_Y; y--) {
        const block = bot.blockAt(new Vec3(x, y, z), false);
        if (!block) throw new Error(`chunk at ${x},${z} not loaded (y=${y})`);
        if (water === null && !isAir(block) && !isPlant(block) && !isWood(block)) {
            water = block.name === 'water';
        }
        if (ground === null && !isPlant(block) && !isWood(block)) ground = y;
        if (water !== null && ground !== null) break;
    }
    return { water: water === true, ground };
}

const hdist = (x, z) => Math.hypot(x - SPAWN.x, z - SPAWN.z);
/** 0 = north (-Z), 90 = east (+X). */
const bearing = (x, z) => (Math.atan2(x - SPAWN.x, -(z - SPAWN.z)) * 180 / Math.PI + 360) % 360;
const round2 = n => Math.round(n * 100) / 100;

function computeTruth(bot) {
    const columns = [];
    for (let x = SPAWN.x - RADIUS; x <= SPAWN.x + RADIUS; x++) {
        for (let z = SPAWN.z - RADIUS; z <= SPAWN.z + RADIUS; z++) {
            if (hdist(x, z) > RADIUS) continue;
            columns.push({ x, z, ...readColumn(bot, x, z) });
        }
    }

    let nearest = null;
    for (const c of columns) {
        if (!c.water) continue;
        const distance = round2(hdist(c.x, c.z));
        if (!nearest || distance < nearest.distance
            || (distance === nearest.distance && (c.x < nearest.x || (c.x === nearest.x && c.z < nearest.z)))) {
            nearest = { x: c.x, z: c.z, distance, bearing: round2(bearing(c.x, c.z)) };
        }
    }

    const groundColumns = columns.filter(c => c.ground !== null);
    let highestY = -Infinity;
    for (const c of groundColumns) if (c.ground > highestY) highestY = c.ground;
    const highestColumns = groundColumns
        .filter(c => Math.abs(c.ground - highestY) <= 1)
        .map(c => ({
            x: c.x,
            z: c.z,
            y: c.ground,
            distance: round2(hdist(c.x, c.z)),
            bearing: round2(bearing(c.x, c.z)),
        }))
        .sort((a, b) => a.distance - b.distance || a.x - b.x || a.z - b.z);

    const platform = bot.blockAt(new Vec3(10, 73, -36), false)?.name;
    const tread = bot.blockAt(new Vec3(10, 63, -13), false)?.name;
    const stair = bot.blockAt(new Vec3(10, 63, -12), false)?.name;
    const present = platform === 'cobblestone'
        && tread === 'cobblestone'
        && stair === 'cobblestone_stairs';
    const centre = { x: 10, z: -26 };

    return {
        spawn: SPAWN,
        water: nearest,
        highest: { y: highestY, columns: highestColumns },
        structures: {
            present,
            bearing: round2(bearing(centre.x, centre.z)),
            distance: round2(hdist(centre.x, centre.z)),
        },
    };
}

function buildNatural(server) {
    server.command('gamerule doDaylightCycle false');
    server.command('gamerule doWeatherCycle false');
    server.command('gamerule doMobSpawning false');
    server.command('gamerule randomTickSpeed 0');
    server.command('difficulty peaceful');
    server.command('time set day');
    server.command('setworldspawn -26 64 -2');

    // ---- N3: stair corridor at x=8..12, z=-8..-44, starting at ground y=63 ----
    server.command('fill 8 62 -8 12 90 -46 air');
    server.command('fill 7 62 -8 7 90 -46 air');
    server.command('fill 13 62 -8 13 90 -46 air');
    server.command('fill 8 61 -8 12 62 -14 minecraft:stone');
    for (let i = 0; i < 10; i++) {
        const y = 63 + i;
        const front = -12 - 2 * i;
        const tread = -13 - 2 * i;
        server.command(`fill 8 ${y} ${front} 12 ${y} ${front} minecraft:cobblestone_stairs[facing=south,half=bottom]`);
        server.command(`fill 8 ${y} ${tread} 12 ${y} ${tread} minecraft:cobblestone`);
        server.command(`fill 7 ${y} ${front} 7 ${y} ${tread} minecraft:oak_fence`);
        server.command(`fill 13 ${y} ${front} 13 ${y} ${tread} minecraft:oak_fence`);
    }
    server.command('fill 8 73 -33 12 73 -40 minecraft:cobblestone');
    server.command('fill 8 74 -33 12 77 -40 air');
    server.command('fill 7 74 -33 7 75 -40 minecraft:oak_fence');
    server.command('fill 13 74 -33 13 75 -40 minecraft:oak_fence');

    // ---- keep the far targets clear so trees cannot block arrival ----
    server.command('fill 448 65 -4 452 78 0 air');
    server.command('fill 48 86 -202 52 98 -198 air');
}

function buildFlat(server) {
    server.command('gamerule doDaylightCycle false');
    server.command('gamerule doWeatherCycle false');
    server.command('gamerule doMobSpawning false');
    server.command('gamerule randomTickSpeed 0');
    server.command('difficulty peaceful');
    server.command('time set day');

    // Re-filling is the idempotent rebuild: water replaces dirt/grass in the
    // boxes, grass replaces the previous hill layers.
    for (const box of Object.values(WATER))
        fillBox(server, box.x1, -63, box.z1, box.x2, -61, box.z2, 'minecraft:water');

    for (let k = 0; k < HILL.layers; k++) {
        const half = HILL.halfWidth - HILL.inset * k;
        const y = HILL.baseY + k;
        fillBox(server,
            HILL.x - half, y, HILL.z - half,
            HILL.x + half, y, HILL.z + half,
            'minecraft:grass_block');
    }
}

const worldDefinition = {
    seed: '0',
    minecraft_version: '1.20.1',
    spawn: SPAWN,
    worlds: {
        natural: { dir: NATURAL_DIR, level_type: 'minecraft:normal', view_distance: 16 },
        flat: { dir: FLAT_DIR, level_type: 'minecraft:flat', view_distance: 6 },
    },
    tasks: {
        W1: {
            description: 'Go north across the flat stream',
            world: 'flat',
            start: { x: 0, y: -60, z: 0 },
            // Deviation from the plan: z=120 lies inside the client's loaded view (view-distance 6),
            // so shouldRoute() would never consult the router; 200 is beyond it. Fixture and timeout unchanged.
            target: { x: 0, y: -60, z: 200 },
            command: '!goToCoordinates(0, -60, 200, 1)',
            look: [],
            timeout_s: 180,
        },
        W2: {
            description: 'Go north across the flat lake',
            world: 'flat',
            start: { x: 2000, y: -60, z: 0 },
            target: { x: 2000, y: -60, z: 160 },
            command: '!goToCoordinates(2000, -60, 160, 1)',
            look: [[1880, -60, 80], [2120, -60, 80], [2000, -60, 180]],
            timeout_s: 420,
        },
        W3: {
            description: 'Go north across the wide flat lake',
            world: 'flat',
            start: { x: 4000, y: -60, z: 0 },
            target: { x: 4000, y: -60, z: 300 },
            command: '!goToCoordinates(4000, -60, 300, 1)',
            look: [],
            timeout_s: 600,
        },
        N2: {
            description: 'Go to a far target over unexplored land',
            world: 'natural',
            start: 'spawn',
            target: { x: 50, y: 86, z: -200 },
            command: '!goToCoordinates(50, 86, -200, 1)',
            look: [],
            timeout_s: 300,
        },
        P1: {
            description: 'Nearest water and highest ground from the fixed spawn',
            world: 'natural',
            start: 'spawn',
            timeout_s: 150,
        },
        P2: {
            description: 'Find a flat 9x9 site and stand on it',
            world: 'natural',
            start: 'spawn',
            timeout_s: 180,
        },
        P3: {
            description: 'Describe water, hills, trees and built things',
            world: 'natural',
            start: 'spawn',
            timeout_s: 150,
        },
        P4: {
            description: 'Recall the lake and the hill from a fixed viewpoint',
            world: 'flat',
            question_point: { x: 6400, y: -60, z: 100 },
            tour: [{ x: 6000, y: -60, z: 30 }, { x: 6400, y: -60, z: -180 }],
            prompt: 'Earlier I showed you a lake and a hill. Without moving, tell me where each one is from where you stand now: a compass direction and a distance in blocks for each.',
            timeout_s: 420,
        },
    },
    fixtures: {
        water: WATER,
        hill: {
            center: { x: HILL.x, z: HILL.z },
            base_y: HILL.baseY,
            layers: HILL.layers,
            half_width: HILL.halfWidth,
            inset: HILL.inset,
            top_y: HILL.baseY + HILL.layers - 1,
        },
    },
};

let natural = null;
let flat = null;
let bot = null;
try {
    // ---- natural world: fixtures then live ground truth ----
    natural = await startServer(NATURAL_DIR, { seed: '0' });
    buildNatural(natural);
    natural.command('save-all flush');
    await sleep(6000);

    bot = await joinBot();
    natural.command('gamemode spectator Probe');
    natural.command('forceload add -90 -66 38 62');
    natural.command('tp Probe -26 68 -2');
    await waitForPosition(bot, SPAWN);
    await bot.waitForChunksToLoad();
    await waitForArea(bot, SPAWN, RADIUS);
    await sleep(1000);

    const truth = computeTruth(bot);
    writeFileSync(new URL('./truth.json', import.meta.url), `${JSON.stringify(truth, null, 2)}\n`);

    natural.command('forceload remove -90 -66 38 62');
    bot.quit();
    bot = null;
    await sleep(1000);
    await natural.stop();
    natural = null;

    // ---- flat world: water boxes + hill ----
    flat = await startServer(FLAT_DIR, { seed: '0', levelType: 'minecraft\\:flat', viewDistance: 6, properties: { 'generate-structures': 'false' } });
    buildFlat(flat);
    flat.command('save-all flush');
    await sleep(6000);
    await flat.stop();
    flat = null;

    writeFileSync(new URL('./world.json', import.meta.url), `${JSON.stringify(worldDefinition, null, 2)}\n`);

    console.log(JSON.stringify(truth, null, 2));
    console.log('world.json written');
} finally {
    try { bot?.quit(); } catch { /* already gone */ }
    await natural?.stop?.();
    await flat?.stop?.();
}
process.exit(0);
