/**
 * Probe runner. One bot in the world at a time.
 *
 *   node probe/run.mjs --tasks all --runs 3 --feed bot --build release
 *
 * Scripted navigation tasks (W1-W3, N2) are driven by a plain Mineflayer
 * controller that types the command as player chat, so no model turn is
 * involved. Model tasks (P1-P4) use the profile's real model through the
 * logging proxy. Ground truth comes from probe/truth.json and the fixture
 * geometry, never from the topography service.
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Vec3 } from 'vec3';
import { startServer } from './server.mjs';
import { join, quit, trackArrival, hdist } from './controller.mjs';
import { createProxy } from './proxy.mjs';
import { loadLongTasks } from './long_tasks.mjs';
import { ensurePristine, restoreWorld, longSchedule } from './world_reset.mjs';
import { scoreP1, scoreP2, scoreP3, scoreP4 } from './score.mjs';
import {
    loadNavTasks, selectNav, isNavSelection, evaluateEnd, pathLength, waterSeconds, deathsPattern,
    countCommands, routeEnds, countHandbacks, navPrompt,
    isLongSelection, selectLong, splitVariant, claimsArrival, restartedBeforePrompt, longKind, legTimeoutSeconds, evaluateLegEnd, evaluateLakeEnd, legExtras, rvMetrics,
    notRunBack, returnPrompt, statedCoords, findSavedPlace, usedSavedPlace, nearbyHandback, classifyLogLine,
    makeEvent, lineSplitter, normalizeNavTasks, RETURN_DELAY_SECONDS,
} from './nav_run.mjs';

export { evaluateEnd, waterSeconds, isWaterAt } from './nav_run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback = null) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : fallback;
};

const RUNS = Number(arg('runs', '3'));
const TASKS = arg('tasks', 'all');
const BUILD = arg('build', 'baseline');
const FEED = arg('feed', 'save');
const VARIANT = arg('variant', null);
const MINDCRAFT = path.resolve(arg('mindcraft', path.join(here, '..')));
const SERVICE = path.resolve(arg('service', process.env.CARTOGRAPHY_SERVICE || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Mindcraft-Topography/worktrees/service-stage1'));
const SERVICE_PORT = Number(arg('port', '8090'));
const PROXY_PORT = Number(arg('proxy-port', '8099'));
const MINDSERVER_PORT = Number(arg('mindserver-port', '8081'));
// Minecraft server port (server.properties, controller, bot); a second lane needs its own.
const MC_PORT = Number(arg('mc-port', '25565'));
// Where the save-less (`--feed bot`) databases live; a second lane needs its own folder.
const MAPS_DIR = arg('maps-dir', null) ? path.resolve(arg('maps-dir')) : null;
const AGENTS = arg('agents', 'all');
const NAV_VARIANTS = arg('nav-variants', null);
const SHOWCASE = process.argv.includes('--showcase');
const WATCH = arg('watch', null);

const world = JSON.parse(readFileSync(path.join(here, 'world.json'), 'utf8'));
const truth = JSON.parse(readFileSync(path.join(here, 'truth.json'), 'utf8'));
const WORLDS = {
    natural: {
        dir: path.resolve(arg('world', process.env.MC_TEST_WORLD_DIR || world.worlds?.natural?.dir
            || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Cartography-data/worlds/seed-0')),
        level_type: world.worlds?.natural?.level_type || 'minecraft:normal',
        view_distance: world.worlds?.natural?.view_distance ?? 16,
    },
    long: {
        dir: path.resolve(arg('long-world', world.worlds?.long?.dir
            || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Cartography-data/worlds/seed-6542604540806855638')),
        seed: world.worlds?.long?.seed || '6542604540806855638',
        level_type: world.worlds?.long?.level_type || 'minecraft:normal',
        view_distance: world.worlds?.long?.view_distance ?? 16,
    },
    flat: {
        dir: path.resolve(arg('flat-world', process.env.MC_TEST_FLAT_DIR || world.worlds?.flat?.dir
            || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Cartography-data/worlds/flat-1')),
        level_type: world.worlds?.flat?.level_type || 'minecraft:flat',
        view_distance: world.worlds?.flat?.view_distance ?? 6,
    },
};
if (!existsSync(path.join(MINDCRAFT, 'keys.json')) && !process.env.DEEPSEEK_API_KEY) {
    throw new Error(`no keys.json in ${MINDCRAFT} and no DEEPSEEK_API_KEY in the environment`);
}
const date = new Date().toISOString().slice(0, 10);
const RESULTS_BASE = arg('results', arg('out', `${date}-${BUILD}`));
const RESULTS = SHOWCASE ? `${RESULTS_BASE}-showcase` : RESULTS_BASE;
const resultsDir = path.join(here, 'results', RESULTS);
const tmpDir = path.join(here, 'tmp');
mkdirSync(resultsDir, { recursive: true });
mkdirSync(tmpDir, { recursive: true });

const gitHead = (dir) => {
    try { return execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); }
    catch { return null; }
};

const httpJson = async (url, init = undefined) => {
    const res = await fetch(url, init);
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
};
const waitFor = async (fn, timeoutMs, label) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const value = await fn();
        if (value) return value;
        await sleep(500);
    }
    throw new Error(`timeout waiting for ${label}`);
};
const settle = ms => sleep(ms);

function kill(child) {
    if (!child || child.killed) return;
    // On Windows a killed process leaves its children (the service's decode workers) running.
    if (process.platform === 'win32' && child.pid) {
        try { execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' }); return; } catch { /* fall back */ }
    }
    try { child.kill(); } catch { /* ignore */ }
}

let server = null;
let proxy = null;
let controller = null;

async function waitHealthy(port) {
    await waitFor(async () => {
        try { return (await httpJson(`http://127.0.0.1:${port}/health`)).status === 200; }
        catch { return false; }
    }, 60000, `service on ${port}`);
}

/** Remove the previous run's save-less databases (the seen ledger must not leak). */
function clearProbeDbs() {
    const dir = MAPS_DIR || path.join(SERVICE, 'maps');
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
        if (!name.startsWith('probe-')) continue;
        try { unlinkSync(path.join(dir, name)); } catch { /* ignore */ }
    }
}

async function startService(taskId, agentName, run) {
    clearProbeDbs();
    const name = `probe-${taskId}-${agentName}-${run}`.replace(/[^A-Za-z0-9._-]+/g, '_');
    const args = ['main.py', '--port', String(SERVICE_PORT)];
    if (FEED === 'bot') {
        args.push('--name', name);
        if (MAPS_DIR) {
            mkdirSync(MAPS_DIR, { recursive: true });
            args.push('--db', path.join(MAPS_DIR, `${name}.db`));
        }
    } else {
        const worldKey = world.tasks[taskId]?.world || 'natural';
        args.push('--world', path.join(WORLDS[worldKey].dir, 'world'));
        args.push('--db', path.join(tmpDir, `${name}.db`));
    }
    const lines = [];
    // Full service log next to the Mindcraft logs (appended: a cold and a seen variant share a name).
    mkdirSync(resultsDir, { recursive: true });
    const serviceLog = path.join(resultsDir, `service-${name}.log`);
    appendFileSync(serviceLog, `---- service start ${new Date().toISOString()} ${args.join(' ')}\n`);
    const child = spawn('python', args, { cwd: SERVICE, stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (data) => {
        const text = String(data);
        try { appendFileSync(serviceLog, text); } catch { /* logging only */ }
        for (const line of text.split(/\r?\n/))
            if (line) lines.push(line);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    try {
        await waitHealthy(SERVICE_PORT);
    } catch (error) {
        kill(child);
        throw error;
    }
    return {
        child,
        routeRequests: () => lines.filter(line => line.includes('route plan')).length,
        tail: (n = 20) => lines.slice(-n),
    };
}

function writeProfile(agentName, taskId, run) {
    const source = path.join(MINDCRAFT, 'profiles', 'probe', `${agentName}.json`);
    const profile = JSON.parse(readFileSync(source, 'utf8'));
    profile.model = {
        api: 'deepseek',
        model: 'deepseek-flash',
        url: `http://127.0.0.1:${PROXY_PORT}/v1`,
    };
    if (VARIANT === 'farline-off' && agentName === 'Topo')
        profile.topography_far_line = false;
    const file = path.join(tmpDir, `${agentName}-${taskId}-${run}${VARIANT ? `-${VARIANT}` : ''}.json`);
    writeFileSync(file, JSON.stringify(profile, null, 2));
    return file;
}

function launchMindcraft(agentName, taskId, run) {
    const profile = writeProfile(agentName, taskId, run);
    const blocked = ['!checkBlueprint', '!checkBlueprintLevel', '!getBlueprint', '!getBlueprintLevel'];
    if (agentName !== 'Topo') {
        // The agent-system baseline exposes native tools outside executeCommand's gate;
        // blocking them here makes Vanilla/Eyes plain even on that base.
        blocked.push('!topography', '!area_composition', '!shoreline', '!recall', '!flatAreas',
            '!bridgeSpan', '!landforms', '!overview');
    }
    const env = {
        ...process.env,
        MINDCRAFT_WORLD: `probe-${taskId}-${agentName}-${run}`,
        // the bot talks to this run's service (a second lane runs its own on another port)
        CARTOGRAPHY_SERVICE_URL: `http://127.0.0.1:${SERVICE_PORT}`,
        SETTINGS_JSON: JSON.stringify({
            host: '127.0.0.1',
            port: MC_PORT,
            minecraft_version: '1.20.1',
            mindserver_port: MINDSERVER_PORT,
            auto_open_ui: false,
            load_memory: false,
            init_message: '',
            blocked_actions: blocked,
        }),
    };
    const logFile = path.join(resultsDir, `mindcraft-${agentName}-${run}-${taskId}${VARIANT ? `-${VARIANT}` : ''}.log`);
    const out = [];
    const listeners = new Set();
    const split = lineSplitter(line => { for (const cb of listeners) cb(line); });
    const child = spawn('node', ['main.js', '--profiles', profile], { cwd: MINDCRAFT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (data) => {
        out.push(String(data));
        if (out.length > 4000) out.shift();
        if (listeners.size) split(String(data));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    writeFileSync(logFile, '');
    const flush = setInterval(() => { try { writeFileSync(logFile, out.join('')); } catch { /* ignore */ } }, 1000);
    flush.unref?.();
    return {
        child,
        log: () => out.join(''),
        onLine: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
        logFile,
        tail: (n = 40) => out.join('').split(/\r?\n/).filter(Boolean).slice(-n),
        stop: () => { clearInterval(flush); kill(child); },
    };
}

function tokensSince(index) {
    let prompt = 0, completion = 0, total = 0, requests = 0;
    for (const record of proxy.records.slice(index)) {
        if (!record.usage) continue;
        requests += 1;
        prompt += record.usage.prompt_tokens ?? 0;
        completion += record.usage.completion_tokens ?? 0;
        total += record.usage.total_tokens ?? ((record.usage.prompt_tokens ?? 0) + (record.usage.completion_tokens ?? 0));
    }
    const cost = (prompt / 1e6) * 0.27 + (completion / 1e6) * 1.10;
    return {
        prompt, completion, total, requests,
        prompt_per_request: requests ? Math.round((prompt / requests) * 10) / 10 : null,
        cost_usd: Math.round(cost * 1e6) / 1e6,
    };
}

async function worldPosition(agentName) {
    return await server.position(agentName);
}

async function waitForAgent(agentName, mc, start) {
    await waitFor(() => /spawned\./i.test(mc.log()), 120000, `${agentName} spawn log`);
    await waitFor(async () => (await worldPosition(agentName)) !== null, 30000, `${agentName} in world`);
    // Player data persists between runs: put the agent at the start and move the
    // controller far away (spectator, no chunk loading near the task).
    server.command('gamemode spectator Probe');
    server.command(`tp ${agentName} ${start.x} ${start.y} ${start.z}`);
    server.command(`tp Probe ${start.x} 200 ${start.z - 1000}`);
    await settle(3000);
    await waitFor(async () => {
        const p = await worldPosition(agentName);
        return p && hdist(p, start) <= 6;
    }, 30000, `${agentName} at the start`);
}

/** Wait until the Topo ledger is non-empty and has stopped changing, and the start chunk is stored. */
async function settleTopo(agentName, start, timeoutMs = 60000) {
    let last = -1;
    let stableSince = Date.now();
    await waitFor(async () => {
        const stats = await httpJson(`http://127.0.0.1:${SERVICE_PORT}/seen_stats?agent=${agentName}`).catch(() => null);
        const count = stats?.body?.chunks ?? 0;
        if (count > 0 && count === last) {
            if (Date.now() - stableSince >= 5000) return true;
        } else {
            last = count;
            stableSince = Date.now();
        }
        return false;
    }, timeoutMs, 'seen ledger stable');
    const cx = Math.floor(start.x / 16), cz = Math.floor(start.z / 16);
    await waitFor(async () => {
        const chunk = await httpJson(`http://127.0.0.1:${SERVICE_PORT}/chunk?cx=${cx}&cz=${cz}`).catch(() => null);
        return chunk?.status === 200;
    }, 30000, 'start chunk in the feed');
    await settle(1500);
}

async function preSee(agentName, points, start) {
    for (const point of points || []) {
        server.command(`tp ${agentName} ${point.x} ${point.y} ${point.z}`);
        await settle(8000);
        server.command(`tp ${agentName} ${start.x} ${start.y} ${start.z}`);
        await settle(8000);
    }
    await waitFor(async () => {
        const p = await worldPosition(agentName);
        return p && hdist(p, start) <= 6;
    }, 30000, `${agentName} back at the start`);
    await settle(3000);
}

function truthForScoring() {
    return { water: truth.water, highest: truth.highest };
}

async function runScripted(agentName, task) {
    const result = await trackArrival(controller, task.target, {
        command: task.command,
        arriveRadius: 3,
        timeoutMs: Number(task.timeout_s || 300) * 1000,
        getPosition: () => worldPosition(agentName),
    });
    return {
        metrics: {
            arrived: result.arrived,
            seconds: Math.round(result.seconds * 10) / 10,
            path_length: result.path_length,
            stuck_events: result.stuck_events,
            replans: null,
            final: result.final,
        },
    };
}

async function askModel(agentName, prompt, timeoutMs = 150000) {
    const replies = [];
    let lastAt = Date.now();
    const onChat = (username, message) => {
        if (username !== agentName) return;
        replies.push(message);
        lastAt = Date.now();
    };
    controller.on('chat', onChat);
    controller.chat(prompt);
    const started = Date.now();
    try {
        while (Date.now() - started < timeoutMs) {
            await settle(500);
            if (replies.length > 0 && Date.now() - lastAt > 15000) break;
        }
    } finally {
        controller.removeListener('chat', onChat);
    }
    return replies.join(' ').trim();
}

async function runModel(agentName, taskId, task) {
    const prompt = taskId === 'P1'
        ? 'Without moving, tell me two things from where you stand: where is the nearest water, and where is the highest ground within 64 blocks? Give a compass direction and a distance in blocks for each.'
        : taskId === 'P2'
            ? 'Find a flat place big enough for a 9x9 house, go there, and tell me when you are standing on it.'
            : 'Without moving, describe what is around you: water, hills, trees and anything built, with compass directions.';
    const askPosition = await worldPosition(agentName);
    const proxyIndex = proxy.records.length;
    const started = Date.now();
    const answer = await askModel(agentName, prompt, Number(task.timeout_s || 150) * 1000);
    const tokens = tokensSince(proxyIndex);
    let score;
    let final = null;
    let extra = {};
    if (taskId === 'P2') {
        // Let the action finish: stop when the agent has been still for 8 s (or 120 s).
        let last = await worldPosition(agentName);
        let stillSince = Date.now();
        while (Date.now() - started < 120000) {
            await settle(1000);
            const p = await worldPosition(agentName);
            if (!p || !last || hdist(p, last) >= 1) { last = p; stillSince = Date.now(); continue; }
            if (Date.now() - stillSince >= 8000) break;
        }
        final = await worldPosition(agentName);
        // Live check: teleport the spectator controller to the agent and read the world.
        if (final) {
            server.command(`tp Probe ${final.x} ${final.y + 1} ${final.z}`);
            await settle(3000);
            try { await controller.waitForChunksToLoad?.(15000); } catch { /* best effort */ }
            score = scoreP2((x, y, z) => controller.blockAt(new Vec3(x, y, z)), final);
        } else {
            score = { score: 0, detail: { reason: 'no final position' } };
        }
        server.command(`tp Probe ${(task.start || world.spawn).x} 200 ${(task.start || world.spawn).z - 1000}`);
        extra = { final, check_position: final };
    } else {
        const ask = askPosition || world.spawn;
        score = scoreP1(answer, truthForScoring(), ask);
    }
    const seconds = (Date.now() - started) / 1000;
    return {
        metrics: {
            seconds: Math.round(seconds * 10) / 10,
            ask_position: askPosition,
            final,
            score: score.score,
            ...extra,
        },
        answer,
        score,
        tokens,
    };
}

async function runP4(agentName, task) {
    const q = task.question_point;
    for (let i = 0; i < task.tour.length; i++) {
        const point = task.tour[i];
        server.command(`tp ${agentName} ${point.x} ${point.y} ${point.z}`);
        await settle(8000);
        controller.chat(i === 0 ? 'This is the lake.' : 'This is the hill.');
        await settle(15000);
    }
    server.command(`tp ${agentName} ${q.x} ${q.y} ${q.z}`);
    await settle(8000);
    if (agentName === 'Topo') await settleTopo(agentName, q);
    const askPosition = await worldPosition(agentName);
    const proxyIndex = proxy.records.length;
    const started = Date.now();
    const answer = await askModel(agentName, task.prompt, Number(task.timeout_s || 420) * 1000);
    const tokens = tokensSince(proxyIndex);
    const water = world.fixtures?.water?.P4 || { x1: 5960, x2: 6040, z1: 60, z2: 120 };
    const lake = {
        centre: { x: Math.round((water.x1 + water.x2) / 2), z: Math.round((water.z1 + water.z2) / 2) },
        nearest_edge: {
            x: Math.min(Math.max(q.x, water.x1), water.x2),
            z: Math.min(Math.max(q.z, water.z1), water.z2),
        },
    };
    const hillFixture = world.fixtures?.hill || { center: { x: 6400, z: -250 }, top_y: -51 };
    const hill = { peak: { x: hillFixture.center.x, z: hillFixture.center.z, y: hillFixture.top_y ?? -51 } };
    const score = scoreP4(answer, q, { lake, hill });
    return {
        metrics: {
            seconds: Math.round((Date.now() - started) / 1000 * 10) / 10,
            ask_position: askPosition,
            question_point: q,
            score: score.score,
            used_overview: /!overview/i.test(mindcraftLog()),
        },
        answer,
        score,
        tokens,
    };
}

let currentMc = null;
function mindcraftLog() { return currentMc?.log() || ''; }

async function runOnce(worldKey, taskId, agentName, run) {
    const task = world.tasks[taskId];
    const start = task.start === 'spawn' || !task.start
        ? (worldKey === 'flat' ? (task.question_point || { x: 0, y: -60, z: 0 }) : world.spawn)
        : task.start;
    console.log(`--- ${taskId} ${agentName} run ${run} (${worldKey})${VARIANT ? ` [${VARIANT}]` : ''}`);
    const service = await startService(taskId, agentName, run);
    const mc = launchMindcraft(agentName, taskId, run);
    currentMc = mc;
    try {
        controller = await join({ username: 'Probe', port: MC_PORT });
        await waitForAgent(agentName, mc, start);
        if (task.look?.length) await preSee(agentName, task.look, start);
        if (agentName === 'Topo') await settleTopo(agentName, start);
        const started = Date.now();
        const outcome = taskId === 'P4' ? await runP4(agentName, task)
            : ['W1', 'W2', 'W3', 'N2'].includes(taskId) ? await runScripted(agentName, task)
                : await runModel(agentName, taskId, task);
        const record = {
            build: BUILD,
            feed: FEED,
            variant: VARIANT,
            task: taskId,
            agent: agentName,
            run,
            at: new Date().toISOString(),
            timeout_s: task.timeout_s,
            routing: agentName === 'Topo',
            seconds: Math.round(((Date.now() - started) / 1000) * 10) / 10,
            fork_commit: gitHead(MINDCRAFT),
            service_commit: gitHead(SERVICE),
            ...outcome,
            tokens: outcome.tokens ?? { prompt: 0, completion: 0, total: 0, requests: 0, prompt_per_request: null, cost_usd: 0 },
            max_block_chars: Math.max(0, ...[...mc.log().matchAll(/\[topography\] perception ok[^\n]*chars=(\d+)/g)]
                .map(match => Number(match[1]))),
            route_requests: service.routeRequests(),
            service_tail: service.tail(10),
            mindcraft_tail: mc.tail(40),
        };
        writeFileSync(path.join(resultsDir, `${taskId}${VARIANT ? `-${VARIANT}` : ''}-${agentName}-${run}.json`),
            `${JSON.stringify(record, null, 2)}\n`);
        console.log(`    ${taskId} ${agentName} run ${run}: ${JSON.stringify(record.metrics)} tokens=${record.tokens.total} routes=${record.route_requests}`);
        return record;
    } finally {
        quit(controller);
        controller = null;
        mc.stop();
        currentMc = null;
        kill(service.child);
        await settle(4000);
    }
}

function writeErrorRecord(taskId, agentName, run, error) {
    const record = {
        build: BUILD, feed: FEED, variant: VARIANT, task: taskId, agent: agentName, run,
        at: new Date().toISOString(), error: String(error?.message || error),
        fork_commit: gitHead(MINDCRAFT), service_commit: gitHead(SERVICE),
    };
    writeFileSync(path.join(resultsDir, `${taskId}${VARIANT ? `-${VARIANT}` : ''}-${agentName}-${run}.json`),
        `${JSON.stringify(record, null, 2)}\n`);
    console.log(`    ${taskId} ${agentName} run ${run}: ERROR ${record.error}`);
}

async function runWithRetry(worldKey, taskId, agentName, run) {
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            return await runOnce(worldKey, taskId, agentName, run);
        } catch (error) {
            const message = String(error?.message || error);
            const retryable = /timeout waiting|EADDRINUSE|did not spawn|kicked|ECONN|socket hang up/i.test(message);
            if (attempt === 1 && retryable) {
                console.warn(`    retrying ${taskId} ${agentName} run ${run}: ${message}`);
                await settle(3000);
                continue;
            }
            writeErrorRecord(taskId, agentName, run, error);
            return null;
        }
    }
    return null;
}

/** One-time per server start: fixed weather and time, deaths objective. */
function prepareNavServer() {
    for (const line of ['gamerule doDaylightCycle false', 'time set day', 'gamerule doWeatherCycle false',
        'weather clear', 'scoreboard objectives add deaths deathCount'])
        server.command(line);
}

async function runNavOnce(taskId, variant, agentName, run, task, navMap) {
    const start = task.start, target = task.target;
    const tag = `${taskId}-${variant}`;
    console.log(`--- ${tag} ${agentName} run ${run} (natural)`);
    const service = await startService(tag, agentName, run);
    const mc = launchMindcraft(agentName, tag, run);
    currentMc = mc;
    try {
        controller = await join({ username: 'Probe', port: MC_PORT });
        await waitForAgent(agentName, mc, start);
        server.command(`gamemode survival ${agentName}`);
        server.command(`scoreboard players set ${agentName} deaths 0`);
        if (variant === 'seen') {
            for (const point of task.look || []) {
                server.command(`tp ${agentName} ${point.x} ${point.y} ${point.z}`);
                await settle(6000);
            }
            server.command(`tp ${agentName} ${start.x} ${start.y} ${start.z}`);
            await waitFor(async () => {
                const p = await worldPosition(agentName);
                return p && hdist(p, start) <= 6;
            }, 30000, `${agentName} back at the start`);
        }
        if (agentName === 'Topo') await settleTopo(agentName, start);

        const proxyIndex = proxy.records.length;
        const logStart = mc.log().length;
        controller.chat(navPrompt(target));
        const began = Date.now();
        const samples = [];
        let outcome = null;
        while (!outcome) {
            await settle(1000);
            const p = await worldPosition(agentName);
            const t = (Date.now() - began) / 1000;
            samples.push(p ? { t, x: p.x, y: p.y, z: p.z, requests: proxy.records.length }
                : { t, x: NaN, y: NaN, z: NaN, requests: proxy.records.length });
            outcome = evaluateEnd(samples, target);
        }
        const match = await server.query(`scoreboard players get ${agentName} deaths`, deathsPattern(agentName), 3000);
        const deaths = match ? Number(match[1]) : null;
        const valid = samples.filter(s => Number.isFinite(s.x));
        const log = mc.log();
        const runLog = log.slice(Math.min(logStart, log.length));
        const ends = routeEnds(runLog);
        const tokens = tokensSince(proxyIndex);
        const record = {
            build: BUILD, feed: FEED, variant, task: taskId, agent: agentName, run,
            at: new Date().toISOString(),
            routing: agentName === 'Topo',
            fork_commit: gitHead(MINDCRAFT), service_commit: gitHead(SERVICE),
            metrics: {
                arrived: outcome.end === 'arrived',
                end: outcome.end,
                seconds: outcome.seconds,
                path_length: pathLength(valid),
                water_seconds: waterSeconds(valid, navMap),
                deaths,
                remaining: outcome.remaining,
                commands: countCommands(runLog),
                handbacks: agentName === 'Topo' ? countHandbacks(ends) : 0,
                route_results: ends,
            },
            tokens,
            route_requests: service.routeRequests(),
            samples: valid.filter((_, i) => i % 5 === 0).map(s => [Math.round(s.t), Math.round(s.x), Math.round(s.y), Math.round(s.z)]),
            service_tail: service.tail(10),
            mindcraft_tail: mc.tail(40),
        };
        writeFileSync(path.join(resultsDir, `${taskId}-${variant}-${agentName}-${run}.json`), `${JSON.stringify(record, null, 2)}\n`);
        console.log(`    ${tag} ${agentName} run ${run}: ${JSON.stringify({ ...record.metrics, route_results: undefined, commands: undefined })} tokens=${tokens.total}`);
        return record;
    } finally {
        quit(controller);
        controller = null;
        mc.stop();
        currentMc = null;
        kill(service.child);
        await settle(4000);
    }
}

/** Navigation runs (`--tasks nav` or nav ids): natural world, Vanilla and Topo, grouped by agent per server start. */
async function runNav() {
    const tasks = loadNavTasks(path.join(here, 'nav_tasks.json'));
    const navMap = JSON.parse(readFileSync(path.join(here, 'natural_map.json'), 'utf8'));
    const plan = selectNav(tasks, TASKS, NAV_VARIANTS);
    const agents = ['Vanilla', 'Topo'].filter(a => AGENTS === 'all' || AGENTS.split(',').map(x => x.trim()).includes(a));

    proxy = createProxy({ port: PROXY_PORT });
    await proxy.listen();
    const config = WORLDS.natural;
    for (const agentName of agents) {
        server = await startServer(config.dir, {
            port: MC_PORT,
            seed: world.seed, levelType: config.level_type, viewDistance: config.view_distance,
        });
        console.log(`server up: natural (${config.dir}); nav agent=${agentName} runs=${RUNS}`);
        try {
            prepareNavServer();
            for (const { id, variant } of plan) {
                for (let run = 1; run <= RUNS; run++) {
                    for (let attempt = 1; attempt <= 2; attempt++) {
                        try {
                            await runNavOnce(id, variant, agentName, run, tasks[id], navMap);
                            break;
                        } catch (error) {
                            const message = String(error?.message || error);
                            if (attempt === 1 && /timeout waiting|EADDRINUSE|did not spawn|kicked|ECONN|socket hang up/i.test(message)) {
                                console.warn(`    retrying ${id}-${variant} ${agentName} run ${run}: ${message}`);
                                await settle(3000);
                                continue;
                            }
                            writeErrorRecord(`${id}-${variant}`, agentName, run, error);
                            break;
                        }
                    }
                }
            }
        } finally {
            await server.stop();
            server = null;
            await settle(3000);
        }
    }
    proxy.close();
    console.log('nav probe done');
    process.exit(0);
}

// ---- Long-route tests (LONG_ROUTE_TEST_PLAN.md section 6): L (LC LW1 LW2 MT) with return leg, RV, M1 ----

function loadLongTasksLocal(file) {
    return normalizeNavTasks(loadLongTasks(file));
}

function loadLongMap() {
    try { return JSON.parse(readFileSync(path.join(here, 'long_map.json'), 'utf8')); } catch { return null; }
}

/** One-time per server start: difficulty, clear weather, deaths objective; fixed day for scored
 *  runs (as in the retest), natural day cycle only for the showcase. */
function prepareLongServer() {
    for (const line of [`difficulty ${SHOWCASE ? 'easy' : 'peaceful'}`, `gamerule doDaylightCycle ${SHOWCASE}`, 'time set day',
        'gamerule doWeatherCycle false', 'weather clear', 'scoreboard objectives add deaths deathCount'])
        server.command(line);
}

async function waitForPlayer(name) {
    const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    console.log(`waiting for player ${name} to join localhost:${MC_PORT} (online-mode=false, 1.20.1)`);
    await waitFor(async () => !!(await server.query('list', new RegExp(`players online:.*\\b${escaped}\\b`), 3000)),
        3600000, `player ${name}`);
}

/** Watcher: spectator, teleported to the agent. */
function placeWatcher(agentName) {
    if (!WATCH) return;
    server.command(`gamemode spectator ${WATCH}`);
    server.command(`tp ${WATCH} ${agentName}`);
}

/**
 * One leg: send `prompt`, sample once a second until `endFn(samples)` returns an outcome.
 * `tracker.pos` always holds the last sampled position (events and the saved place use it).
 */
async function runLeg({ agentName, mc, service, navMap, prompt, endFn, deathsBefore, tracker, onTick }) {
    const proxyIndex = proxy.records.length;
    const logStart = mc.log().length;
    const routesBefore = service.routeRequests();
    const events = [];
    const began = Date.now();
    const stopEvents = mc.onLine((line) => {
        const c = classifyLogLine(line);
        if (c) events.push(makeEvent((Date.now() - began) / 1000, c.kind, c.text, tracker.pos));
    });
    const samples = [];
    let outcome = null;
    let claimed = null;
    const onClaim = (username, message) => {
        if (claimed || username !== agentName || !claimsArrival(message)) return;
        const p = tracker.pos;
        claimed = { t: Math.round((Date.now() - began) / 1000), x: p ? Math.round(p.x) : null, y: p ? Math.round(p.y) : null, z: p ? Math.round(p.z) : null };
    };
    controller.on('chat', onClaim);
    try {
        controller.chat(prompt);
        while (!outcome) {
            await settle(1000);
            const p = await worldPosition(agentName);
            const t = (Date.now() - began) / 1000;
            samples.push(p ? { t, x: p.x, y: p.y, z: p.z, requests: proxy.records.length }
                : { t, x: NaN, y: NaN, z: NaN, requests: proxy.records.length });
            if (p) tracker.pos = p;
            if (onTick) onTick(p);
            outcome = endFn(samples);
        }
    } finally {
        stopEvents();
        controller.removeListener('chat', onClaim);
    }
    const match = await server.query(`scoreboard players get ${agentName} deaths`, deathsPattern(agentName), 3000);
    const deathsTotal = match ? Number(match[1]) : null;
    const valid = samples.filter(s => Number.isFinite(s.x));
    const log = mc.log();
    const runLog = log.slice(Math.min(logStart, log.length));
    const ends = routeEnds(runLog);
    const commands = countCommands(runLog);
    const metrics = {
        arrived: outcome.end === 'arrived',
        end: outcome.end,
        seconds: outcome.seconds,
        path_length: pathLength(valid),
        water_seconds: navMap?.water ? waterSeconds(valid, navMap) : null,
        deaths: deathsTotal === null ? null : deathsTotal - (deathsBefore ?? 0),
        remaining: outcome.remaining,
        commands,
        handbacks: agentName === 'Topo' ? countHandbacks(ends) : 0,
        route_results: ends,
        ...legExtras(valid, commands),
        claimed_arrival: !!claimed,
        claimed_at: claimed,
    };
    return {
        metrics,
        tokens: tokensSince(proxyIndex),
        route_requests: service.routeRequests() - routesBefore,
        samples: valid.filter((_, i) => i % 5 === 0).map(s => [Math.round(s.t), Math.round(s.x), Math.round(s.y), Math.round(s.z)]),
        events,
        deathsTotal,
        runLog,
        valid,
    };
}

const legRecord = leg => ({
    metrics: leg.metrics, tokens: leg.tokens, route_requests: leg.route_requests, samples: leg.samples, events: leg.events,
});

async function fetchOverview(agentName, point) {
    try {
        const res = await httpJson(`http://127.0.0.1:${SERVICE_PORT}/overview?x=${Math.round(point.x)}&z=${Math.round(point.z)}&radius=2048&agent=${agentName}`);
        return { status: res.status, cells: res.body?.cells ?? null, features: res.body?.features ?? null };
    } catch (error) {
        return { error: String(error?.message || error) };
    }
}

async function runLongOnce(taskId, agentName, run, task, navMap, variant = 'cold') {
    const kind = longKind(taskId);
    const tag = `${taskId}-${variant}`;
    const isM1 = kind === 'M1';
    const start = isM1 ? task.shore : task.start;
    const target = task.target;
    console.log(`--- ${tag} ${agentName} run ${run} (long${SHOWCASE ? ', showcase' : ''}${WATCH ? `, watch ${WATCH}` : ''})`);
    const service = await startService(tag, agentName, run);
    const mc = launchMindcraft(agentName, tag, run);
    currentMc = mc;
    const tracker = { pos: null };
    let keepAway = false;
    let lastAway = 0;
    const onTick = (p) => {
        if (!WATCH || !p) return;
        if (!keepAway && nearbyHandback(mc.log(), WATCH)) keepAway = true;
        if (keepAway && Date.now() - lastAway >= 5000) {
            lastAway = Date.now();
            server.command(`tp ${WATCH} ${(p.x + 40).toFixed(1)} ${(p.y + 10).toFixed(1)} ${p.z.toFixed(1)}`);
        }
    };
    try {
        controller = await join({ username: 'Probe', port: MC_PORT });
        await waitForAgent(agentName, mc, start);
        server.command(`gamemode survival ${agentName}`);
        server.command(`scoreboard players set ${agentName} deaths 0`);
        const args = { agentName, mc, service, navMap, tracker, onTick };
        const record = {
            build: BUILD, feed: FEED, variant, task: taskId, kind, agent: agentName, run,
            at: new Date().toISOString(),
            world: 'restored from pristine at server start',
            routing: agentName === 'Topo',
            showcase: SHOWCASE || undefined,
            watch: WATCH || undefined,
            fork_commit: gitHead(MINDCRAFT), service_commit: gitHead(SERVICE),
        };
        if (isM1) {
            const said = [];
            const onChat = (username, message) => { if (username === agentName) said.push(message); };
            controller.on('chat', onChat);
            let saved = null;
            const stopSaved = mc.onLine((line) => {
                if (saved || !line.includes("commandName: '!rememberHere'")) return;
                const p = tracker.pos;
                saved = { name: findSavedPlace(line)?.name ?? '', x: p ? Math.round(p.x) : null, y: p ? Math.round(p.y) : null, z: p ? Math.round(p.z) : null };
            });
            const idle = async (ms) => {
                for (let waited = 0; waited < ms; waited += 1000) {
                    await settle(1000);
                    const p = await worldPosition(agentName);
                    if (p) tracker.pos = p;
                    onTick(p);
                }
            };
            try {
                placeWatcher(agentName);
                // Let the model finish looking at the lake before it is moved: at least 15 s, then
                // until 12 s pass with no model activity (requests, commands, replies), at most 90 s.
                let lastActivity = Date.now();
                const stopActivity = mc.onLine((line) => {
                    if (/Awaiting .*response|Received\.|parsed command|Agent executed|full response/.test(line)) lastActivity = Date.now();
                });
                const showStart = Date.now();
                let proxySeen = proxy.records.length;
                try {
                    controller.chat(task.prompt_show);
                    await idle(15000);
                    while (Date.now() - showStart < 90000) {
                        if (proxy.records.length !== proxySeen) { proxySeen = proxy.records.length; lastActivity = Date.now(); }
                        if (Date.now() - lastActivity >= 12000) break;
                        await idle(1000);
                    }
                } finally {
                    stopActivity();
                }
                record.show_wait_s = Math.round((Date.now() - showStart) / 1000);
                server.command(`tp ${agentName} ${task.far_point.x} ${task.far_point.y} ${task.far_point.z}`);
                placeWatcher(agentName);
                await idle(8000);
                if (agentName === 'Topo') await settleTopo(agentName, task.far_point);
                const overview = agentName === 'Topo' ? await fetchOverview(agentName, task.far_point) : null;
                const leg = await runLeg({
                    ...args, prompt: task.prompt_walk, deathsBefore: 0,
                    endFn: samples => evaluateLakeEnd(samples, task),
                });
                Object.assign(record, legRecord(leg));
                record.m1 = {
                    saved_place: saved,
                    stated_coords: statedCoords(said, task.shore),
                    used_saved_place: usedSavedPlace(leg.runLog),
                    overview_before_walk: overview,
                };
            } finally {
                controller?.removeListener('chat', onChat);
                stopSaved();
            }
        } else {
            if (variant === 'seen') {
                // Seen variant: a look round the task's area first (same tour for both agents).
                for (const point of task.look || []) {
                    server.command(`tp ${agentName} ${point.x} ${point.y} ${point.z}`);
                    await settle(8000);
                }
                server.command(`tp ${agentName} ${start.x} ${start.y} ${start.z}`);
                await waitFor(async () => {
                    const p = await worldPosition(agentName);
                    return p && hdist(p, start) <= 6;
                }, 30000, `${agentName} back at the start`);
                await settle(3000);
                record.looked = (task.look || []).length;
            }
            if (agentName === 'Topo') await settleTopo(agentName, start);
            if (restartedBeforePrompt(mc.log())) throw new Error('agent restarted before the prompt');
            placeWatcher(agentName);
            const timeoutS = legTimeoutSeconds(taskId);
            const out = await runLeg({
                ...args, prompt: navPrompt(target), deathsBefore: 0,
                endFn: samples => evaluateLegEnd(samples, target, timeoutS),
            });
            if (kind === 'RV') Object.assign(out.metrics, rvMetrics(out.valid, out.events, task));
            Object.assign(record, legRecord(out));
            if (kind === 'long') {
                if (out.metrics.arrived) {
                    await settle(RETURN_DELAY_SECONDS * 1000);
                    const back = await runLeg({
                        ...args, prompt: returnPrompt(start), deathsBefore: out.deathsTotal ?? 0,
                        endFn: samples => evaluateLegEnd(samples, start, timeoutS),
                    });
                    record.back = legRecord(back);
                } else {
                    record.back = notRunBack();
                }
            }
        }
        if (WATCH) record.watcher_kept_away = keepAway;
        record.service_tail = service.tail(10);
        record.mindcraft_tail = mc.tail(40);
        writeFileSync(path.join(resultsDir, `${taskId}-${variant}-${agentName}-${run}.json`), `${JSON.stringify(record, null, 2)}\n`);
        console.log(`    ${tag} ${agentName} run ${run}: ${JSON.stringify({ ...record.metrics, route_results: undefined, commands: undefined })} tokens=${record.tokens.total}`
            + (record.back ? ` back=${record.back.metrics.end}` : ''));
        return record;
    } finally {
        quit(controller);
        controller = null;
        mc.stop();
        currentMc = null;
        kill(service.child);
        await settle(4000);
    }
}

/** `--tasks scored|long|RV|M1|LC,M1` (scored = long,MT-seen,RV; M1 only when named): fresh seed world, Vanilla and Topo, grouped by agent per server start. */
async function runLong() {
    const tasks = loadLongTasksLocal(path.join(here, 'long_tasks.json'));
    const ids = selectLong(TASKS).filter(entry => tasks[splitVariant(entry).id]);
    const navMap = loadLongMap();
    const agents = ['Vanilla', 'Topo'].filter(a => AGENTS === 'all' || AGENTS.split(',').map(x => x.trim()).includes(a));

    proxy = createProxy({ port: PROXY_PORT });
    await proxy.listen();
    const config = WORLDS.long;
    const serverOptions = {
        port: MC_PORT,
        seed: config.seed, levelType: config.level_type, viewDistance: config.view_distance,
        properties: { difficulty: SHOWCASE ? 'easy' : 'peaceful' },
    };
    // a pristine copy of the seed world, restored at every server start (see world_reset.mjs)
    const pristine = await ensurePristine(config.dir, async () => {
        const fresh = await startServer(config.dir, serverOptions);
        await fresh.stop();
        await settle(2000);
    });
    if (pristine.created) console.log(`world reset: pristine world generated${pristine.setAside ? `; the played world kept as ${pristine.setAside}` : ''}`);
    for (const { agent: agentName, entries } of longSchedule(ids, agents)) {
        restoreWorld(config.dir);
        server = await startServer(config.dir, serverOptions);
        console.log(`server up: long (${config.dir}, world restored); agent=${agentName} tasks=${entries.join(',')} runs=${RUNS}`);
        try {
            prepareLongServer();
            if (WATCH) await waitForPlayer(WATCH);
            for (const entry of entries) {
                const { id, variant } = splitVariant(entry);
                for (let run = 1; run <= RUNS; run++) {
                    for (let attempt = 1; attempt <= 2; attempt++) {
                        try {
                            await runLongOnce(id, agentName, run, tasks[id], navMap, variant);
                            break;
                        } catch (error) {
                            const message = String(error?.message || error);
                            if (attempt === 1 && /timeout waiting|EADDRINUSE|did not spawn|kicked|ECONN|socket hang up|restarted before the prompt/i.test(message)) {
                                console.warn(`    retrying ${id}-${variant} ${agentName} run ${run}: ${message}`);
                                await settle(3000);
                                continue;
                            }
                            writeErrorRecord(`${id}-${variant}`, agentName, run, error);
                            break;
                        }
                    }
                }
            }
        } finally {
            await server.stop();
            server = null;
            await settle(3000);
        }
    }
    proxy.close();
    console.log('long probe done');
    process.exit(0);
}

async function main() {
    if (isLongSelection(TASKS)) return await runLong();
    if (isNavSelection(TASKS, loadNavTasksSafe())) return await runNav();
    const allTasks = ['W1', 'W2', 'W3', 'N2', 'P1', 'P2', 'P3', 'P4'];
    const variantTasks = VARIANT === 'farline-off' ? ['P1'] : allTasks;
    const taskFilter = TASKS === 'all' ? variantTasks : TASKS.split(',').map(t => t.trim().toUpperCase());
    const taskAgents = {
        W1: ['Vanilla', 'Topo'], W2: ['Vanilla', 'Topo'], W3: ['Vanilla', 'Topo'],
        N2: ['Vanilla', 'Topo'],
        P1: ['Vanilla', 'Eyes', 'Topo'], P2: ['Vanilla', 'Eyes', 'Topo'],
        P3: ['Vanilla', 'Eyes', 'Topo'], P4: ['Vanilla', 'Eyes', 'Topo'],
    };
    const wanted = AGENTS === 'all' ? null : new Set(AGENTS.split(',').map(a => a.trim()));
    const agentsFor = (taskId) => VARIANT === 'farline-off'
        ? ['Topo']
        : (taskAgents[taskId] || []).filter(a => !wanted || wanted.has(a));

    const byWorld = new Map();
    for (const taskId of allTasks) {
        if (!taskFilter.includes(taskId)) continue;
        const worldKey = world.tasks[taskId]?.world || 'natural';
        if (!byWorld.has(worldKey)) byWorld.set(worldKey, []);
        byWorld.get(worldKey).push(taskId);
    }

    proxy = createProxy({ port: PROXY_PORT });
    await proxy.listen();

    for (const [worldKey, taskIds] of byWorld) {
        const config = WORLDS[worldKey];
        server = await startServer(config.dir, {
            port: MC_PORT,
            seed: world.seed,
            levelType: config.level_type,
            viewDistance: config.view_distance,
            properties: worldKey === 'flat' ? { 'generate-structures': 'false' } : null,
        });
        console.log(`server up: ${worldKey} (${config.dir}); build=${BUILD} feed=${FEED} runs=${RUNS}`);
        try {
            for (const taskId of taskIds) {
                for (const agentName of agentsFor(taskId)) {
                    for (let run = 1; run <= RUNS; run++)
                        await runWithRetry(worldKey, taskId, agentName, run);
                }
            }
        } finally {
            await server.stop();
            server = null;
            await settle(3000);
        }
    }

    proxy.close();
    console.log('probe done');
    process.exit(0);
}

function loadNavTasksSafe() {
    try { return loadNavTasks(path.join(here, 'nav_tasks.json')); } catch { return {}; }
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) main().catch(async (error) => {
    console.error(error);
    if (server) await server.stop().catch(() => {});
    if (proxy) proxy.close();
    process.exit(1);
});
