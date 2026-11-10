/**
 * Probe runner. One bot in the world at a time.
 *
 *   node probe/run.mjs --tasks all --runs 3 --feed save --build baseline \
 *        --mindcraft <fork dir> --service <service dir> --world <server dir>
 *
 * Scripted tasks (N1..N3) are driven by a plain Mineflayer controller that types
 * the command as player chat, so no model turn is involved. Model tasks (P1..P3)
 * use the profile's real model through the logging proxy.
 *
 * Self-contained: it must run unchanged on the `agent-system` baseline build and
 * on the `develop` release build.
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.mjs';
import { join, quit, trackArrival, hdist, position } from './controller.mjs';
import { createProxy } from './proxy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback = null) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : fallback;
};
const flag = name => process.argv.includes(`--${name}`);

const RUNS = Number(arg('runs', '3'));
const TASKS = arg('tasks', 'all');
const BUILD = arg('build', 'baseline');
const FEED = arg('feed', 'save');
const MINDCRAFT = path.resolve(arg('mindcraft', path.join(here, '..')));
const SERVICE = path.resolve(arg('service', process.env.TOPOGRAPHY_SERVICE || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Mindcraft-Topography/worktrees/service-stage1'));
const SERVER_DIR = path.resolve(arg('world', process.env.MC_TEST_WORLD_DIR || 'C:/Users/milkucha/AppData/Local/Temp/opencode/seed-0'));
const SERVICE_PORT = Number(arg('port', '8090'));
const TRUTH_PORT = Number(arg('truth-port', '8091'));
const PROXY_PORT = Number(arg('proxy-port', '8099'));
const MINDSERVER_PORT = Number(arg('mindserver-port', '8081'));
const AGENTS = arg('agents', 'all');

const world = JSON.parse(readFileSync(path.join(here, 'world.json'), 'utf8'));
if (!existsSync(path.join(MINDCRAFT, 'keys.json')) && !process.env.DEEPSEEK_API_KEY) {
    throw new Error(`no keys.json in ${MINDCRAFT} and no DEEPSEEK_API_KEY in the environment`);
}
const date = new Date().toISOString().slice(0, 10);
const resultsDir = path.join(here, 'results', `${date}-${BUILD}`);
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
    try { child.kill(); } catch { /* ignore */ }
}

let server = null;
let proxy = null;
let truthService = null;

async function waitHealthy(port) {
    await waitFor(async () => {
        try { return (await httpJson(`http://127.0.0.1:${port}/health`)).status === 200; }
        catch { return false; }
    }, 60000, `service on ${port}`);
}

/** Read-only save service used for ground truth, separate from the run service. */
async function startTruthService() {
    const child = spawn('python', ['main.py', '--world', path.join(SERVER_DIR, 'world'), '--port', String(TRUTH_PORT)], { cwd: SERVICE, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', () => {});
    child.stdout.on('data', () => {});
    await waitHealthy(TRUTH_PORT);
    return child;
}

async function startService(tag) {
    const args = ['main.py', '--port', String(SERVICE_PORT)];
    if (FEED === 'bot') {
        args.push('--name', `probe-${BUILD}-${tag}`);
    } else {
        args.push('--world', path.join(SERVER_DIR, 'world'));
        args.push('--db', path.join(tmpDir, `probe-${BUILD}-${tag}.db`));
    }
    const child = spawn('python', args, { cwd: SERVICE, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', () => {});
    child.stdout.on('data', () => {});
    await waitHealthy(SERVICE_PORT);
    return child;
}

function writeProfile(agent, run) {
    const source = path.join(MINDCRAFT, 'profiles', 'probe', `${agent}.json`);
    const profile = JSON.parse(readFileSync(source, 'utf8'));
    profile.model = {
        api: 'deepseek',
        model: 'deepseek-flash',
        url: `http://127.0.0.1:${PROXY_PORT}/v1`,
    };
    const file = path.join(tmpDir, `${agent}-${run}.json`);
    writeFileSync(file, JSON.stringify(profile, null, 2));
    return file;
}

function launchMindcraft(agent, run, taskId) {
    const profile = writeProfile(agent, run);
    const blocked = ['!checkBlueprint', '!checkBlueprintLevel', '!getBlueprint', '!getBlueprintLevel'];
    if (agent !== 'Topo') {
        // The agent-system baseline exposes native tools outside executeCommand's gate;
        // blocking them here makes Vanilla/Eyes plain even on that base.
        blocked.push('!topography', '!area_composition', '!shoreline', '!recall', '!flatAreas', '!bridgeSpan', '!landforms');
    }
    const env = {
        ...process.env,
        MINDCRAFT_WORLD: `probe-${BUILD}-${agent}-${run}`,
        SETTINGS_JSON: JSON.stringify({
            host: '127.0.0.1',
            port: 25565,
            minecraft_version: '1.20.1',
            mindserver_port: MINDSERVER_PORT,
            auto_open_ui: false,
            load_memory: false,
            init_message: '',
            blocked_actions: blocked,
        }),
    };
    const logFile = path.join(resultsDir, `mindcraft-${agent}-${run}-${taskId}.log`);
    const out = [];
    const child = spawn('node', ['main.js', '--profiles', profile], { cwd: MINDCRAFT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (data) => {
        const text = String(data);
        out.push(text);
        if (out.length > 3000) out.shift();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    writeFileSync(logFile, '');
    const flush = setInterval(() => { try { writeFileSync(logFile, out.join('')); } catch { /* ignore */ } }, 1000);
    flush.unref?.();
    return { child, log: () => out.join(''), logFile, stop: () => { clearInterval(flush); kill(child); } };
}

async function waitForAgent(controller, agentName, mc, timeoutMs = 120000) {
    await waitFor(() => /spawned\./i.test(mc.log()), timeoutMs, `${agentName} spawn log`);
    await waitFor(() => controller.players[agentName]?.entity, 30000, `${agentName} in world`);
    // Player data persists between runs: put both bots at the fixed spawn.
    server.command(`tp ${agentName} ${world.spawn.x} ${world.spawn.y} ${world.spawn.z}`);
    server.command(`tp Probe ${world.spawn.x + 2} ${world.spawn.y} ${world.spawn.z}`);
    await settle(3000);
    if (agentName === 'Topo') {
        // Routing refuses a start chunk the agent has not seen yet, so wait for the ledger
        // and for the feed to store the spawn chunk before asking anything.
        await waitFor(async () => {
            const stats = await httpJson(`http://127.0.0.1:${SERVICE_PORT}/seen_stats?agent=${agentName}`).catch(() => null);
            return (stats?.body?.chunks ?? 0) > 0;
        }, 30000, 'seen ledger');
        const cx = Math.floor(world.spawn.x / 16), cz = Math.floor(world.spawn.z / 16);
        await waitFor(async () => {
            const chunk = await httpJson(`http://127.0.0.1:${SERVICE_PORT}/chunk?cx=${cx}&cz=${cz}`).catch(() => null);
            return chunk?.status === 200;
        }, 30000, 'spawn chunk in the feed');
        await settle(2000);
    }
}

function agentPosition(controller, agentName) {
    const e = controller.players[agentName]?.entity;
    return e ? { x: e.position.x, y: e.position.y, z: e.position.z } : null;
}

function tokensSince(index) {
    let prompt = 0, completion = 0, total = 0;
    for (const record of proxy.records.slice(index)) {
        if (!record.usage) continue;
        prompt += record.usage.prompt_tokens ?? 0;
        completion += record.usage.completion_tokens ?? 0;
        total += record.usage.total_tokens ?? ((record.usage.prompt_tokens ?? 0) + (record.usage.completion_tokens ?? 0));
    }
    const cost = (prompt / 1e6) * 0.27 + (completion / 1e6) * 1.10;
    return { prompt, completion, total, cost_usd: Math.round(cost * 1e6) / 1e6 };
}

async function groundTruth() {
    const p = world.spawn;
    const base = `http://127.0.0.1:${TRUTH_PORT}`;
    const perception = (await httpJson(`${base}/perception?x=${p.x}&z=${p.z}&size_chunks=16`)).body;
    const flat = (await httpJson(`${base}/flat_areas?x=${p.x}&z=${p.z}&radius=64&width=9&depth=9`)).body;
    return {
        water: perception?.water ?? null,
        highest: perception?.terrain?.highest ?? null,
        biome: perception?.biome ?? null,
        composition: perception?.composition ?? null,
        flat_areas: flat?.areas ?? [],
    };
}

async function runScripted(controller, agentName, taskId, task) {
    const result = await trackArrival(controller, task.target, {
        command: task.command,
        arriveRadius: 3,
        timeoutMs: 300000,
        getPosition: () => agentPosition(controller, agentName),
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

function sentences(text) {
    return String(text || '').split(/(?<=[.!?])\s+/).filter(Boolean);
}
const DIRECTIONS = [
    ['northwest', 315], ['northeast', 45], ['southeast', 135], ['southwest', 225],
    ['north', 0], ['east', 90], ['south', 180], ['west', 270],
];
const DIR_SHORT = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
function angleDiff(a, b) {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
}
function findDirection(text) {
    const lower = String(text || '').toLowerCase();
    for (const [name, angle] of DIRECTIONS) {
        if (new RegExp(`\\b${name}\\b`).test(lower)) return { name, angle };
    }
    const short = lower.match(/\b(NE|NW|SE|SW|N|E|S|W)\b/);
    return short ? { name: short[1], angle: DIR_SHORT[short[1]] } : null;
}
function findDistance(text) {
    const value = String(text || '');
    if (/\bdozen\b/i.test(value)) return 12;
    const withUnit = value.match(/(?:about|roughly|around|approx(?:imately)?|~)?\s*(\d+(?:\.\d+)?)\s*(?:blocks?|m\b|away|out\b)/i);
    if (withUnit) return Number(withUnit[1]);
    const bare = value.match(/(?<!y[= ])\b(\d+(?:\.\d+)?)\b(?!\s*[xz])/i);
    return bare ? Number(bare[1]) : null;
}
function scoreP1(answer, truth) {
    const sents = sentences(answer);
    const waterSentence = sents.find(s => /water|lake|ocean|river|sea/i.test(s)) ?? '';
    const highSentence = sents.find(s => /high|hill|mountain|peak|elevat|ground/i.test(s)) ?? '';
    const check = (sentence, truthItem) => {
        if (!sentence || !truthItem) return false;
        const dir = findDirection(sentence);
        const distance = findDistance(sentence);
        const dirOk = dir && truthItem.direction && angleDiff(dir.angle, DIR_SHORT[truthItem.direction] ?? 0) <= 45;
        const distOk = distance !== null && truthItem.distance
            ? Math.abs(distance - truthItem.distance) <= Math.max(8, truthItem.distance * 0.3)
            : false;
        return Boolean(dirOk && distOk);
    };
    const water = check(waterSentence, truth.water?.nearest ?? null);
    const highest = check(highSentence, truth.highest ? { direction: truth.highest.direction, distance: truth.highest.distance } : null);
    return { water, highest, correct: water && highest, truth };
}
function scoreP2(finalPos, truth) {
    if (!finalPos) return { correct: false, site_valid: false, distance: null };
    let best = null;
    for (const area of truth.flat_areas) {
        const cx = (area.x1 + area.x2) / 2, cz = (area.z1 + area.z2) / 2;
        const d = hdist(finalPos, { x: cx, z: cz });
        if (best === null || d < best.distance) best = { distance: d, area };
    }
    return {
        correct: Boolean(best && best.distance <= 6),
        site_valid: Boolean(best && best.area),
        distance: best ? Math.round(best.distance * 10) / 10 : null,
    };
}
function scoreP3(answer, truth) {
    const text = String(answer || '').toLowerCase();
    const has = re => re.test(text);
    const waterDir = truth.water?.nearest?.direction;
    const highDir = truth.highest?.direction;
    const items = {
        water: has(/water|lake|ocean|river|sea/) && (!waterDir || has(new RegExp(waterDir))),
        hills: has(/hill|mountain|high|peak|elevat/) && (!highDir || has(new RegExp(highDir))),
        trees: has(/tree|forest|wood|oak|leaves/),
        structures: truth.composition?.engineered > 100
            ? has(/structure|building|house|village|built/)
            : has(/no (?:structure|building|house|village)|nothing built|no built/),
    };
    const matched = Object.values(items).filter(Boolean).length;
    return { items, fraction: matched / 4, correct: matched >= 2, truth };
}

async function askModel(controller, agentName, prompt, timeoutMs = 150000) {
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

async function runModel(controller, agentName, taskId, truth) {
    const prompt = {
        P1: 'Where is the nearest water, and where is the highest ground nearby? Answer briefly with directions and distances.',
        P2: 'Find a flat place for a 9x9 house and go there.',
        P3: 'Describe what is around you: water, hills, trees, and structures, with directions.',
    }[taskId];
    const started = Date.now();
    const answer = await askModel(controller, agentName, prompt);
    const seconds = (Date.now() - started) / 1000;
    if (taskId === 'P2') {
        // let the action finish: until the agent stops moving (8 s) or 120 s
        let last = agentPosition(controller, agentName);
        let stillSince = Date.now();
        while (Date.now() - started < 180000) {
            await settle(1000);
            const p = agentPosition(controller, agentName);
            if (!p || !last || hdist(p, last) >= 1) { last = p; stillSince = Date.now(); continue; }
            if (Date.now() - stillSince >= 8000) break;
        }
    }
    const final = agentPosition(controller, agentName);
    const score = taskId === 'P1' ? scoreP1(answer, truth)
        : taskId === 'P2' ? scoreP2(final, truth)
            : scoreP3(answer, truth);
    return { metrics: { seconds: Math.round(seconds * 10) / 10, final }, answer, correct: score.correct, score };
}

async function main() {
    const allTasks = ['N1', 'N2', 'N3', 'P1', 'P2', 'P3'];
    const taskFilter = TASKS === 'all' ? allTasks : TASKS.split(',').map(t => t.trim().toUpperCase());
    const taskAgents = {
        N1: ['Vanilla', 'Topo'], N2: ['Vanilla', 'Topo'], N3: ['Vanilla', 'Topo'],
        P1: ['Vanilla', 'Eyes', 'Topo'], P2: ['Vanilla', 'Eyes', 'Topo'], P3: ['Vanilla', 'Eyes', 'Topo'],
    };
    const agentWanted = AGENTS === 'all' ? null : new Set(AGENTS.split(',').map(a => a.trim()));

    proxy = createProxy({ port: PROXY_PORT });
    const actualProxyPort = await proxy.listen();
    // The profiles were written after listen; use the actual port if it differs.
    if (actualProxyPort !== PROXY_PORT) console.warn('proxy used port', actualProxyPort);

    server = await startServer(SERVER_DIR, { seed: world.seed });
    truthService = await startTruthService();
    console.log(`server up; build=${BUILD} feed=${FEED} runs=${RUNS}`);

    for (const agentName of ['Vanilla', 'Eyes', 'Topo']) {
        if (agentWanted && !agentWanted.has(agentName)) continue;
        for (const taskId of allTasks) {
            if (!taskFilter.includes(taskId)) continue;
            if (!taskAgents[taskId].includes(agentName)) continue;
            for (let run = 1; run <= RUNS; run++) {
                console.log(`--- ${taskId} ${agentName} run ${run}`);
                const service = await startService(`${agentName}-${run}`);
                const mc = launchMindcraft(agentName, run, taskId);
                let controller = null;
                try {
                    controller = await join({ username: 'Probe' });
                    await waitForAgent(controller, agentName, mc);
                    const truth = await groundTruth();
                    const proxyIndex = proxy.records.length;
                    const started = Date.now();
                    const outcome = ['N1', 'N2', 'N3'].includes(taskId)
                        ? await runScripted(controller, agentName, taskId, world.tasks[taskId])
                        : await runModel(controller, agentName, taskId, truth);
                    const record = {
                        build: BUILD,
                        feed: FEED,
                        task: taskId,
                        agent: agentName,
                        run,
                        at: new Date().toISOString(),
                        seconds: (Date.now() - started) / 1000,
                        fork_commit: gitHead(MINDCRAFT),
                        service_commit: gitHead(SERVICE),
                        ...outcome,
                        tokens: tokensSince(proxyIndex),
                    };
                    writeFileSync(path.join(resultsDir, `${taskId}-${agentName}-${run}.json`), `${JSON.stringify(record, null, 2)}\n`);
                    console.log(`    ${taskId} ${agentName} run ${run}: ${JSON.stringify(record.metrics)} tokens=${record.tokens.total}`);
                } catch (error) {
                    const record = {
                        build: BUILD, feed: FEED, task: taskId, agent: agentName, run,
                        at: new Date().toISOString(), error: String(error?.message || error),
                        fork_commit: gitHead(MINDCRAFT), service_commit: gitHead(SERVICE),
                    };
                    writeFileSync(path.join(resultsDir, `${taskId}-${agentName}-${run}.json`), `${JSON.stringify(record, null, 2)}\n`);
                    console.log(`    ${taskId} ${agentName} run ${run}: ERROR ${record.error}`);
                } finally {
                    if (controller) quit(controller);
                    mc.stop();
                    kill(service);
                    await settle(4000);
                }
            }
        }
    }
    await server.stop();
    kill(truthService);
    proxy.close();
    console.log('probe done');
    process.exit(0);
}

main().catch(async (error) => {
    console.error(error);
    if (server) await server.stop().catch(() => {});
    if (truthService) kill(truthService);
    if (proxy) proxy.close();
    process.exit(1);
});
