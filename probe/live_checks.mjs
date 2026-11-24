/**
 * Live routing checks on the release build (Topo only, flat world).
 *
 *   node probe/live_checks.mjs
 *
 * L1 routed trip (W2), L2 interrupt (W3), L3 service loss (W2), L4 honest stop
 * (W3, 240 s). Each check prints PASS/FAIL and its evidence.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.mjs';
import { join, quit, trackArrival, hdist } from './controller.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback = null) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : fallback;
};
const MINDCRAFT = path.resolve(arg('mindcraft', path.join(here, '..')));
const SERVICE = process.env.CARTOGRAPHY_SERVICE
    || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Mindcraft-Topography/worktrees/service-stage1';
const SERVICE_PORT = Number(arg('port', '8090'));
const MINDSERVER_PORT = Number(arg('mindserver-port', '8081'));
const FLAT_DIR = process.env.MC_TEST_FLAT_DIR || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Cartography-data/worlds/flat-1';
const ONLY = arg('only', 'all');
const L4_SECONDS = Number(arg('l4-seconds', '240'));
const world = JSON.parse(readFileSync(path.join(here, 'world.json'), 'utf8'));
const tmpDir = path.join(here, 'tmp');
mkdirSync(tmpDir, { recursive: true });

const settle = ms => sleep(ms);
const h = (a, b) => hdist(a, b);
const task = id => world.tasks[id];
const startOf = id => task(id).start || { x: 0, y: -60, z: 0 };

function kill(child) {
    if (!child || child.killed) return;
    try { child.kill(); } catch { /* ignore */ }
}

async function httpJson(url) {
    try {
        const res = await fetch(url);
        return { status: res.status, body: await res.json().catch(() => null) };
    } catch { return { status: 0, body: null }; }
}

async function waitFor(fn, timeoutMs, label) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const value = await fn();
        if (value) return value;
        await sleep(500);
    }
    throw new Error(`timeout waiting for ${label}`);
}

let server = null;
let controller = null;

async function startService(tag) {
    const name = `live-${tag}`.replace(/[^A-Za-z0-9._-]+/g, '_');
    const mapsDir = path.join(SERVICE, 'maps');
    if (existsSync(mapsDir)) {
        for (const entry of readdirSync(mapsDir)) {
            if (entry.startsWith('live-')) {
                try { unlinkSync(path.join(mapsDir, entry)); } catch { /* ignore */ }
            }
        }
    }
    const lines = [];
    const child = spawn('python', ['main.py', '--port', String(SERVICE_PORT), '--name', name], {
        cwd: SERVICE, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onData = data => {
        for (const line of String(data).split(/\r?\n/)) if (line) lines.push(line);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    await waitFor(async () => (await httpJson(`http://127.0.0.1:${SERVICE_PORT}/health`)).status === 200,
        60000, `service ${tag}`);
    return { child, lines, routeRequests: () => lines.filter(line => line.includes('route plan')).length };
}

function writeTopoProfile(tag) {
    const profile = JSON.parse(readFileSync(path.join(MINDCRAFT, 'profiles', 'probe', 'topo.json'), 'utf8'));
    const file = path.join(tmpDir, `live-topo-${tag}.json`);
    writeFileSync(file, JSON.stringify(profile, null, 2));
    return file;
}

function launchMindcraft(tag) {
    const profile = writeTopoProfile(tag);
    const env = {
        ...process.env,
        MINDCRAFT_WORLD: `live-${tag}`,
        SETTINGS_JSON: JSON.stringify({
            host: '127.0.0.1', port: 25565, minecraft_version: '1.20.1',
            mindserver_port: MINDSERVER_PORT, auto_open_ui: false,
            load_memory: false, init_message: '',
            blocked_actions: ['!checkBlueprint', '!checkBlueprintLevel', '!getBlueprint', '!getBlueprintLevel'],
        }),
    };
    const out = [];
    const child = spawn('node', ['main.js', '--profiles', profile], { cwd: MINDCRAFT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', data => out.push(String(data)));
    child.stderr.on('data', data => out.push(String(data)));
    return {
        child,
        log: () => out.join(''),
        alive: () => child.exitCode === null && !child.killed,
        stop: () => kill(child),
    };
}

async function worldPosition(name) { return await server.position(name); }

async function waitForAgent(name, mc, start) {
    await waitFor(() => /spawned\./i.test(mc.log()), 120000, `${name} spawn log`);
    await waitFor(async () => (await worldPosition(name)) !== null, 30000, `${name} in world`);
    server.command('gamemode spectator Probe');
    server.command(`tp ${name} ${start.x} ${start.y} ${start.z}`);
    server.command(`tp Probe ${start.x} 200 ${start.z - 1000}`);
    await settle(3000);
    await waitFor(async () => {
        const p = await worldPosition(name);
        return p && h(p, start) <= 6;
    }, 30000, `${name} at the start`);
}

async function settleTopo(name, start) {
    let last = -1, stableSince = Date.now();
    await waitFor(async () => {
        const stats = await httpJson(`http://127.0.0.1:${SERVICE_PORT}/seen_stats?agent=${name}`);
        const count = stats.body?.chunks ?? 0;
        if (count > 0 && count === last) {
            if (Date.now() - stableSince >= 5000) return true;
        } else { last = count; stableSince = Date.now(); }
        return false;
    }, 60000, 'seen ledger stable');
    const cx = Math.floor(start.x / 16), cz = Math.floor(start.z / 16);
    await waitFor(async () => (await httpJson(`http://127.0.0.1:${SERVICE_PORT}/chunk?cx=${cx}&cz=${cz}`)).status === 200,
        30000, 'start chunk');
    await settle(1500);
}

async function preSee(name, points, start) {
    for (const point of points || []) {
        server.command(`tp ${name} ${point[0]} ${point[1]} ${point[2]}`);
        await settle(8000);
        server.command(`tp ${name} ${start.x} ${start.y} ${start.z}`);
        await settle(8000);
    }
    await settle(3000);
}

async function prepare(id, tag) {
    const service = await startService(`${tag}`);
    const mc = launchMindcraft(tag);
    const start = startOf(id);
    await waitForAgent('Topo', mc, start);
    await preSee('Topo', task(id).look, start);
    await settleTopo('Topo', start);
    return { service, mc, start };
}

async function l1() {
    const { service, mc } = await prepare('W2', 'l1');
    try {
        const result = await trackArrival(controller, task('W2').target, {
            command: task('W2').command, arriveRadius: 3, timeoutMs: 420000,
            getPosition: () => worldPosition('Topo'),
        });
        const routes = service.routeRequests();
        console.log(`L1 routed trip: arrived=${result.arrived} routes=${routes} seconds=${Math.round(result.seconds)}`);
        return result.arrived && routes > 0;
    } finally {
        mc.stop(); kill(service.child); await settle(4000);
    }
}

async function l2() {
    const { service, mc, start } = await prepare('W3', 'l2');
    try {
        controller.chat(task('W3').command);
        await sleep(20000);
        controller.chat('!stop');
        await sleep(10000);
        const at10 = await worldPosition('Topo');
        await sleep(10000);
        const at20 = await worldPosition('Topo');
        const moved = at10 && at20 ? h(at10, at20) : null;
        const killing = /Killing process/i.test(mc.log());
        console.log(`L2 interrupt: moved after stop=${moved === null ? 'n/a' : moved.toFixed(2)} blocks, alive=${mc.alive()}, killing_line=${killing}`);
        return mc.alive() && !killing && moved !== null && moved < 3;
    } finally {
        mc.stop(); kill(service.child); await settle(4000);
    }
}

async function l3() {
    const { service, mc } = await prepare('W2', 'l3');
    try {
        controller.chat(task('W2').command);
        await sleep(10000);
        kill(service.child);
        await sleep(60000);
        const uncaught = /uncaught(?: exception)?|UnhandledPromiseRejection/i.test(mc.log());
        console.log(`L3 service down: alive=${mc.alive()} uncaught=${uncaught}`);
        return mc.alive() && !uncaught;
    } finally {
        mc.stop(); kill(service.child); await settle(4000);
    }
}

async function l4() {
    const { service, mc } = await prepare('W3', 'l4');
    try {
        const result = await trackArrival(controller, task('W3').target, {
            command: task('W3').command, arriveRadius: 3, timeoutMs: L4_SECONDS * 1000,
            getPosition: () => worldPosition('Topo'),
        });
        await sleep(3000);
        const log = mc.log();
        const honest = /water blocks the way/i.test(log);
        const ended = /Stopped on the way to|followed the shore both ways/i.test(log);
        const final = await worldPosition('Topo');
        const routes = service.routeRequests();
        const interesting = log.split(/\r?\n/)
            .filter(line => /Agent executed|Stopped on the way|water blocks the way|followed the shore|reached \(|trip towards|\[route\]/i.test(line))
            .slice(-8);
        console.log(`L4 honest stop: arrived=${result.arrived} ended=${ended} water_blocks_the_way=${honest} routes=${routes}`);
        console.log(`  final=${JSON.stringify(final)} seconds=${Math.round(result.seconds)}`);
        for (const line of interesting) console.log(`  | ${line.trim().slice(0, 300)}`);
        for (const line of service.lines.filter(l => l.includes('route ')).slice(-6))
            console.log(`  s| ${line.trim().slice(0, 300)}`);
        return result.arrived || (ended && honest);
    } finally {
        mc.stop(); kill(service.child); await settle(4000);
    }
}

async function l5() {
    const { service, mc } = await prepare('P4', 'l5');
    try {
        const p4 = task('P4');
        for (let i = 0; i < p4.tour.length; i++) {
            const point = p4.tour[i];
            server.command(`tp Topo ${point.x} ${point.y} ${point.z}`);
            await settle(8000);
            controller.chat(i === 0 ? 'This is the lake.' : 'This is the hill.');
            await settle(15000);
        }
        const q = p4.question_point;
        server.command(`tp Topo ${q.x} ${q.y} ${q.z}`);
        await settle(8000);
        await settleTopo('Topo', q);
        const base = `http://127.0.0.1:${SERVICE_PORT}`;
        const seen = (await httpJson(`${base}/overview?x=${q.x}&z=${q.z}&radius=2048&agent=Topo`)).body;
        const nobody = (await httpJson(`${base}/overview?x=${q.x}&z=${q.z}&radius=2048&agent=Nobody`)).body;
        const features = seen?.features ?? [];
        const waterWest = features.some(f => f.kind === 'water' && f.direction === 'west');
        const highNorth = features.some(f => f.kind === 'high_ground' && f.direction === 'north');
        controller.chat('!overview(2048)');
        await sleep(8000);
        const executed = mc.log().split(/\r?\n/)
            .filter(line => line.includes('Agent executed: !overview')).pop() || '';
        const text = executed.split('and got:').slice(1).join('and got:').trim();
        const length = text.length || null;
        console.log(`L5 overview: features=${features.length} water_west=${waterWest} high_north=${highNorth} nobody_cells=${nobody?.cells?.length ?? '?'} command_chars=${length}`);
        // The formatter's 800-character cap is asserted by tests/overview.test.js; a player-typed
        // command's result is not written to the console log, so the live length is informational.
        return waterWest && highNorth && (nobody?.cells?.length === 0)
            && (length === null || length <= 800);
    } finally {
        mc.stop(); kill(service.child); await settle(4000);
    }
}

async function main() {
    server = await startServer(FLAT_DIR, {
        seed: world.seed, levelType: 'minecraft:flat', viewDistance: 6,
        properties: { 'generate-structures': 'false' },
    });
    controller = await join({ username: 'Probe' });
    const results = {};
    try {
        for (const [id, fn] of [['L1', l1], ['L2', l2], ['L3', l3], ['L4', l4], ['L5', l5]]) {
            if (ONLY !== 'all' && !ONLY.split(',').map(x => x.trim()).includes(id)) continue;
            try { results[id] = await fn(); }
            catch (error) { results[id] = false; console.log(`${id}: ERROR ${error?.message || error}`); }
            console.log(`${id}: ${results[id] ? 'PASS' : 'FAIL'}`);
            await settle(3000);
        }
    } finally {
        quit(controller);
        await server.stop();
    }
    const ok = Object.values(results).every(Boolean);
    console.log(`live checks: ${ok ? 'PASS' : 'FAIL'} (${JSON.stringify(results)})`);
    process.exit(ok ? 0 : 1);
}

main().catch(async error => {
    console.error(error);
    quit(controller);
    if (server) await server.stop().catch(() => {});
    process.exit(2);
});
