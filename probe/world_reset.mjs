/**
 * Long-route world hygiene and run order.
 *
 * - The world is restored from a pristine copy (`world-pristine`, generated once from the seed and never
 *   played in) at every server start, so what one agent dug or placed never reaches the other.
 *   A world that was played in before the first pristine copy existed is kept as `world-used-<stamp>`.
 * - With both agents, the order alternates per task (and the first agent alternates between tasks), so
 *   drift over the hours (API latency, provider load) does not fall on one agent.
 */
import { cpSync, existsSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

export const PRISTINE = 'world-pristine';

/**
 * Make sure `<dir>/world-pristine` exists. If not, set any existing `world` aside and call
 * `generate()` (start and stop a server in `dir`) to create a fresh `world`, then copy it.
 * @returns {Promise<{created: boolean, setAside: string|null}>}
 */
export async function ensurePristine(dir, generate, { now = () => new Date() } = {}) {
    const pristine = path.join(dir, PRISTINE);
    if (existsSync(pristine)) return { created: false, setAside: null };
    const world = path.join(dir, 'world');
    let setAside = null;
    if (existsSync(world)) {
        setAside = `world-used-${now().toISOString().replace(/[:.]/g, '-')}`;
        renameSync(world, path.join(dir, setAside));
    }
    await generate();
    if (!existsSync(world)) throw new Error(`world reset: the server did not create ${world}`);
    cpSync(world, pristine, { recursive: true });
    return { created: true, setAside };
}

/** Replace `<dir>/world` with a copy of the pristine world (the server must be stopped). */
export function restoreWorld(dir) {
    const pristine = path.join(dir, PRISTINE);
    if (!existsSync(pristine)) throw new Error(`world reset: no ${pristine}`);
    const world = path.join(dir, 'world');
    rmSync(world, { recursive: true, force: true });
    cpSync(pristine, world, { recursive: true });
}

/**
 * Server sessions for a long run: [{ agent, entries }]. One agent: one session with every task.
 * Both: per task one session per agent, the first agent alternating from task to task.
 */
export function longSchedule(entries, agents) {
    if (agents.length <= 1) return agents.map(agent => ({ agent, entries: [...entries] }));
    const out = [];
    entries.forEach((entry, i) => {
        const order = i % 2 === 0 ? agents : [...agents].reverse();
        for (const agent of order) out.push({ agent, entries: [entry] });
    });
    return out;
}
