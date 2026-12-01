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
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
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
const SERVER_DIR = path.resolve(arg('world', process.env.MC_TEST_WORLD_DIR || 'C:/Users/milkucha/Desktop/DEV/PROJECTS/MINECRAFT/Cartography-data/worlds/seed-0'));
const PORT = Number(arg('port', '8090'));
const NAME = `fresh-${Date.now()}`;
const world = JSON.parse(readFileSync(path.join(here, 'world.json'), 'utf8'));

// node:http avoids a Node 22 undici parser assertion seen with rapid fetch polling.
const get = (path) => new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port: PORT, path }, (response) => {
        let body = '';
        response.on('data', chunk => { body += chunk; });
        response.on('end', () => {
            try { resolve({ status: response.statusCode, body: JSON.parse(body) }); }
            catch { resolve({ status: response.statusCode, body: null }); }
        });
    });
    request.on('error', () => resolve({ status: 0, body: null }));
    request.setTimeout(3000, () => { request.destroy(); resolve({ status: 0, body: null }); });
});

const server = await startServer(SERVER_DIR, { seed: '0' });
const service = spawn('python', ['main.py', '--name', NAME, '--port', String(PORT)], { cwd: SERVICE, stdio: ['ignore', 'pipe', 'pipe'] });
service.stderr.on('data', () => {});
for (let i = 0; i < 120; i++) {
    if ((await get('/health')).status === 200) break;
    await sleep(250);
}
const health = (await get('/health')).body;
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
const cx = Math.floor(world.spawn?.x ?? -26) >> 4;
const cz = Math.floor(world.spawn?.z ?? -2) >> 4;
for (let i = 0; i < 90; i++) {
    await sleep(1000);
    const stats = await get('/seen_stats?agent=Topo');
    seen = Number(stats.body?.chunks) || 0;
    const chunk = await get(`/chunk?cx=${cx}&cz=${cz}`);
    if (seen > 0 && chunk.status === 200) break;
}
console.log('SEEN', seen);
await sleep(3000); // let the spawn greeting finish before the command
const replies = [];
const onChat = (username, message) => { if (username === 'Topo') replies.push(message); };
controller.on('chat', onChat);
controller.chat('!flatAreas(-26, -2, 64, 9, 9)');
await sleep(8000);
controller.removeListener('chat', onChat);
const reply = replies.join(' | ');
console.log('FLAT_AREAS_REPLY', String(reply).replace(/\n/g, ' | ').slice(0, 300));
const recall = (await get('/recall?x=0&z=0')).body;
console.log('RECALL_SOURCE', recall?.source ?? recall?.error);
const dbDir = path.join(SERVICE, 'maps');
console.log('DB', existsSync(dbDir) ? readdirSync(dbDir).filter(f => f.includes(NAME)).join(',') : '(no maps dir)');

quit(controller);
mc.kill();
service.kill();
await server.stop();
process.exit(0);
