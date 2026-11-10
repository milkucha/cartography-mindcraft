/**
 * Fresh-install check: a clean checkout + the README steps only.
 *
 *   node probe/fresh_check.mjs --mindcraft <clean fork checkout> --service <service checkout>
 *
 * Starts a throwaway server and the service with `--name` (no save, no plugin),
 * starts Mindcraft from the clean checkout, waits for the map to fill, then runs
 * one player-typed `!flatAreas` command and checks the stored record.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.mjs';
import { join, quit, position } from './controller.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : fallback;
};
const MINDCRAFT = path.resolve(arg('mindcraft', path.join(here, '..')));
const SERVICE = path.resolve(arg('service', 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Mindcraft-Topography/worktrees/fresh-service'));
const SERVER_DIR = path.resolve(arg('world', process.env.MC_TEST_WORLD_DIR || 'C:/Users/milkucha/AppData/Local/Temp/opencode/seed-0'));
const PORT = Number(arg('port', '8090'));
const NAME = `fresh-${Date.now()}`;

const server = await startServer(SERVER_DIR, { seed: '0' });
const service = spawn('python', ['main.py', '--name', NAME, '--port', String(PORT)], { cwd: SERVICE, stdio: ['ignore', 'pipe', 'pipe'] });
service.stderr.on('data', () => {});
for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break; } catch { /* wait */ }
    await sleep(250);
}
const health = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
console.log('HEALTH', JSON.stringify({ loader: health.loader_available, hot: health.hot_chunks }));

const env = {
    ...process.env,
    MINDCRAFT_WORLD: NAME,
    SETTINGS_JSON: JSON.stringify({
        host: '127.0.0.1', port: 25565, minecraft_version: '1.20.1',
        mindserver_port: 8083, auto_open_ui: false, load_memory: false, init_message: '',
        blocked_actions: ['!checkBlueprint', '!checkBlueprintLevel', '!getBlueprint', '!getBlueprintLevel'],
    }),
};
const mc = spawn('node', ['main.js', '--profiles', 'profiles/probe/topo.json'], { cwd: MINDCRAFT, env, stdio: ['ignore', 'pipe', 'pipe'] });
const log = [];
mc.stdout.on('data', d => log.push(String(d)));
mc.stderr.on('data', d => log.push(String(d)));
const controller = await join({ username: 'FreshCheck' });
let seen = 0;
for (let i = 0; i < 60; i++) {
    await sleep(1000);
    try { seen = (await (await fetch(`http://127.0.0.1:${PORT}/seen_stats?agent=Topo`)).json()).chunks; } catch { /* wait */ }
    if (seen > 0) break;
}
console.log('SEEN', seen);
const reply = await new Promise(resolve => {
    const timer = setTimeout(() => resolve('(no reply)'), 20000);
    controller.on('chat', (username, message) => {
        if (username !== 'Topo') return;
        clearTimeout(timer);
        resolve(message);
    });
    controller.chat('!flatAreas(-26, -2, 64, 9, 9)');
});
console.log('FLAT_AREAS_REPLY', String(reply).replace(/\n/g, ' | ').slice(0, 300));
const recall = await (await fetch(`http://127.0.0.1:${PORT}/recall?x=0&z=0`)).json();
console.log('RECALL_SOURCE', recall.source ?? recall.error);
const dbDir = path.join(SERVICE, 'maps');
console.log('DB', existsSync(dbDir) ? readdirSync(dbDir).filter(f => f.includes(NAME)).join(',') : '(no maps dir)');

quit(controller);
mc.kill();
service.kill();
await server.stop();
process.exit(0);
