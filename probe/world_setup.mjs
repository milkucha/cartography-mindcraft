/**
 * Build the probe fixtures once and write `probe/world.json`.
 *
 * Fixed seed 0, spawn (-26, -2). N1 is 476 blocks east across a lake/coast;
 * N2 is 198 blocks north over land the bot has not visited; N3 is a cobblestone
 * stair corridor (stairs with full-block treads, fenced sides) ending on a
 * platform; P2's flat 9x9 site is 34 blocks north of spawn.
 */
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.mjs';

const dir = process.env.MC_TEST_WORLD_DIR || 'C:/Users/milkucha/AppData/Local/Temp/opencode/seed-0';
const server = await startServer(dir, { seed: '0' });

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

// ---- clear the two far targets so trees cannot block arrival ----
server.command('fill 448 65 -4 452 78 0 air');
server.command('fill 48 86 -202 52 98 -198 air');

server.command('save-all flush');
await sleep(6000);
await server.stop();

const world = {
    seed: '0',
    minecraft_version: '1.20.1',
    spawn: { x: -26, y: 68, z: -2 },
    tasks: {
        N1: {
            description: 'Go to the far target across water',
            target: { x: 450, y: 65, z: -2 },
            command: '!goToCoordinates(450, 65, -2, 1)',
        },
        N2: {
            description: 'Go to a far target over unexplored land',
            target: { x: 50, y: 86, z: -200 },
            command: '!goToCoordinates(50, 86, -200, 1)',
        },
        N3: {
            description: 'Stair corridor, fixed goal past the stairs',
            start: { x: 10, y: 63, z: -8 },
            target: { x: 10, y: 74, z: -36 },
            command: '!goToCoordinates(10, 74, -36, 1)',
        },
        P2: {
            description: 'Find a flat 9x9 place for a house and go there',
            center: { x: -29, y: 63, z: -36 },
        },
    },
};
writeFileSync(new URL('./world.json', import.meta.url), `${JSON.stringify(world, null, 2)}\n`);
console.log('world.json written');
process.exit(0);
