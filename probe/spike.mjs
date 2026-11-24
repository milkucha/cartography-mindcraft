/**
 * Feed spike: what does forwarding chunks cost the bot?
 *
 * Two plain Mineflayer bots join the natural world (view-distance 16), each with
 * its own `Feed` from the release build, against a service started with
 * `--name spike`. Measures per chunk: serialise milliseconds, JSON bytes and
 * bytes after gzip; plus the peak queue and the time both queues take to drain.
 *
 * Throwaway measurement: it imports `Feed` and wraps `serialize` and the fetch,
 * nothing is added to `src/`.
 */
import { spawn } from 'node:child_process';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import mineflayer from 'mineflayer';
import { startServer } from './server.mjs';
import { Feed } from '../src/agent/topography/feed.js';

const gunzipAsync = promisify(gunzip);
const SERVICE = process.env.CARTOGRAPHY_SERVICE
    || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Mindcraft-Topography/worktrees/service-stage1';
const NATURAL_DIR = process.env.MC_TEST_WORLD_DIR || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Cartography-data/worlds/seed-0';
const PORT = Number(process.env.SPIKE_PORT || '8090');
const BOTS = ['SpikeA', 'SpikeB'];

const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const worst = list => (list.length ? Math.max(...list) : null);
const round = (value, digits = 2) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);

function kill(child) {
    if (!child || child.killed) return;
    try { child.kill(); } catch { /* ignore */ }
}

async function waitHealthy() {
    for (let i = 0; i < 120; i++) {
        try {
            const res = await fetch(`http://127.0.0.1:${PORT}/health`);
            if (res.ok) return;
        } catch { /* not up yet */ }
        await sleep(500);
    }
    throw new Error('service did not become healthy');
}

function joinBot(username) {
    const bot = mineflayer.createBot({
        host: '127.0.0.1', port: 25565, username, version: '1.20.1', auth: 'offline',
    });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${username} did not spawn`)), 120000);
        bot.once('spawn', () => { clearTimeout(timer); resolve(bot); });
        bot.once('error', error => { clearTimeout(timer); reject(error); });
        bot.once('kicked', reason => { clearTimeout(timer); reject(new Error(`kicked: ${reason}`)); });
    });
}

async function main() {
    const service = spawn('python', ['main.py', '--port', String(PORT), '--name', 'spike'], {
        cwd: SERVICE, stdio: ['ignore', 'pipe', 'pipe'],
    });
    service.stderr.on('data', () => {});
    service.stdout.on('data', () => {});
    let server = null;
    const bots = [];
    const feeds = [];
    try {
        await waitHealthy();
        server = await startServer(NATURAL_DIR, { seed: '0' });

        for (const username of BOTS) {
            const bot = await joinBot(username);
            bots.push(bot);
            await bot.waitForChunksToLoad?.().catch(() => {});
        }
        await sleep(5000);

        const stats = [];
        for (let i = 0; i < bots.length; i++) {
            const bot = bots[i];
            const record = {
                name: BOTS[i], serialise: [], before: [], after: [], chunks: 0, batches: 0,
                peak_queue: 0,
            };
            const agent = { name: BOTS[i], bot, prompter: { profile: {} }, memory: null };
            const feed = new Feed(agent, {
                fetchImpl: async (url, init) => {
                    if (String(url).includes('/chunk_raw') && init?.body) {
                        try {
                            const raw = Buffer.isBuffer(init.body) ? init.body : Buffer.from(init.body);
                            const json = (init.headers?.['Content-Encoding'] || init.headers?.['content-encoding']) === 'gzip'
                                ? await gunzipAsync(raw)
                                : raw;
                            const payload = JSON.parse(json.toString('utf8'));
                            const count = payload.chunks?.length || 1;
                            record.chunks += count;
                            record.batches += 1;
                            record.after.push(raw.length / count);
                        } catch { /* measurement must never break the feed */ }
                    }
                    return globalThis.fetch(url, init);
                },
            });
            const original = feed.serialize.bind(feed);
            feed.serialize = (cx, cz) => {
                const started = process.hrtime.bigint();
                const payload = original(cx, cz);
                const ms = Number(process.hrtime.bigint() - started) / 1e6;
                if (payload) {
                    record.serialise.push(ms);
                    record.before.push(Buffer.byteLength(JSON.stringify(payload), 'utf8'));
                }
                return payload;
            };
            feed.attach(bot);
            feeds.push(feed);
            stats.push(record);
        }

        const started = Date.now();
        let quiet = 0;
        let sawWork = false;
        let firstEmpty = null;
        while (Date.now() - started < 90000) {
            await sleep(50);
            for (let i = 0; i < feeds.length; i++)
                stats[i].peak_queue = Math.max(stats[i].peak_queue, feeds[i].queue.size);
            const busy = feeds.some(feed => feed.queue.size > 0 || feed.inflight > 0);
            if (busy) sawWork = true;
            if (sawWork && !busy && firstEmpty === null) firstEmpty = (Date.now() - started) / 1000;
            quiet = busy ? 0 : quiet + 1;
            if (quiet >= 100) break;   // 5 s with nothing queued
        }
        const drained = firstEmpty ?? (Date.now() - started) / 1000;

        console.log('\n# Feed spike (two bots, natural world, view-distance 16)\n');
        console.log('| Bot | Chunks | Batches | Serialise mean ms | Serialise worst ms | JSON bytes/chunk mean | gzip bytes/chunk mean | gzip worst | Peak queue | Drained s |');
        console.log('|---|---|---|---|---|---|---|---|---|---|');
        for (const row of stats) {
            console.log(`| ${row.name} | ${row.chunks} | ${row.batches} | ${round(mean(row.serialise))} | ${round(worst(row.serialise))} | ${round(mean(row.before), 0)} | ${round(mean(row.after), 0)} | ${round(worst(row.after), 0)} | ${row.peak_queue} | ${round(drained, 1)} |`);
        }
        const serialiseOk = stats.every(row => mean(row.serialise) < 2);
        const drainOk = drained <= 60;
        console.log('');
        console.log(`Criteria: mean serialise < 2 ms per chunk: ${serialiseOk ? 'PASS' : 'FAIL'}; each queue empty within 60 s: ${drainOk ? 'PASS' : 'FAIL'}`);
        return { serialiseOk, drainOk, stats, drained };
    } finally {
        for (const bot of bots) { try { bot.quit(); } catch { /* ignore */ } }
        if (server) await server.stop().catch(() => {});
        kill(service);
    }
}

main().then(result => process.exit(result.serialiseOk && result.drainOk ? 0 : 1))
    .catch(error => { console.error(error); process.exit(2); });
