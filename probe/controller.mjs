/**
 * A plain Mineflayer bot used as the probe's controller: joins the world, sends
 * commands as player chat (Mindcraft executes a player-typed command without a
 * model turn), samples a target agent's position once a second and computes the
 * navigation metrics.
 */
import mineflayer from 'mineflayer';

export const STUCK_MOVE_BLOCKS = 2;
export const STUCK_MS = 15000;

export async function join({ host = '127.0.0.1', port = 25565, username = 'Probe', version = '1.20.1', timeoutMs = 60000 } = {}) {
    const bot = mineflayer.createBot({ host, port, username, version, auth: 'offline' });
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('controller did not spawn')), timeoutMs);
        bot.once('spawn', () => { clearTimeout(timer); resolve(); });
        bot.once('error', (error) => { clearTimeout(timer); reject(error); });
        bot.once('kicked', (reason) => { clearTimeout(timer); reject(new Error(`kicked: ${reason}`)); });
    });
    return bot;
}

export function position(bot) {
    const p = bot?.entity?.position;
    return p ? { x: p.x, y: p.y, z: p.z } : null;
}

/** Horizontal distance. */
export const hdist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * Drive one scripted navigation task.
 *
 * Sends `command` once, then samples the target's position once a second until
 * it is within `arriveRadius` of `target` (2D) or the timeout expires. A stuck
 * event is 15 s with less than 2 blocks of movement.
 */
export async function trackArrival(bot, target, {
    command = null,
    arriveRadius = 3,
    timeoutMs = 240000,
    sampleMs = 1000,
    onSample = null,
    signal = null,
    getPosition = null,
} = {}) {
    const sample = getPosition ? async () => getPosition() : () => position(bot);
    const samples = [];
    const stuck = [];
    let lastMovedAt = Date.now();
    let lastPos = await sample();
    let pathLength = 0;
    let arrived = false;
    let stuckOpen = false;
    if (command) bot.chat(command);
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        if (signal?.aborted) break;
        await new Promise(resolve => setTimeout(resolve, sampleMs));
        const p = await sample();
        if (!p) continue;
        const moved = lastPos ? hdist(lastPos, p) : 0;
        pathLength += moved;
        if (moved >= STUCK_MOVE_BLOCKS) {
            lastMovedAt = Date.now();
            stuckOpen = false;
        }
        lastPos = p;
        samples.push({ t: Date.now() - started, x: p.x, y: p.y, z: p.z });
        onSample?.(p, samples.length);
        if (hdist(p, target) <= arriveRadius) { arrived = true; break; }
        if (!stuckOpen && Date.now() - lastMovedAt >= STUCK_MS) {
            stuck.push({ t: Date.now() - started, x: p.x, z: p.z });
            stuckOpen = true;
            lastMovedAt = Date.now(); // one event per 15 s window
        }
    }
    return {
        arrived,
        seconds: (Date.now() - started) / 1000,
        path_length: Math.round(pathLength * 10) / 10,
        samples,
        stuck_events: stuck.length,
        stuck,
        final: await sample(),
    };
}

export function quit(bot) {
    try { bot.quit(); } catch { /* already gone */ }
}
