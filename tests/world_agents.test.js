import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import settings from '../src/agent/settings.js';
import { botDir, worldName } from '../src/utils/botpaths.js';
import { validateNameFormat } from '../src/agent/connection_handler.js';

const load = f => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
// The three test agents: Vanilla (plain Mindcraft), Eyes (Mindcraft + vision), Topo (Mindcraft + topography, no vision).
const P = { Vanilla: load('profiles/probe/vanilla.json'), Eyes: load('profiles/probe/eyes.json'), Topo: load('profiles/probe/topo.json') };

test('botDir keeps the legacy layout without a world and namespaces with one', () => {
    const saved = { env: process.env.MINDCRAFT_WORLD, set: settings.world_name };
    try {
        delete process.env.MINDCRAFT_WORLD; settings.world_name = '';
        assert.equal(botDir('Bot'), './bots/Bot');
        settings.world_name = 'survival 1';
        assert.equal(worldName(), 'survival_1');
        assert.equal(botDir('Bot'), './bots/Bot/worlds/survival_1');
        process.env.MINDCRAFT_WORLD = '../evil';
        assert.equal(botDir('Bot'), './bots/Bot/worlds/_evil'); // no path traversal
        assert.ok(!botDir('Bot').includes('..'));
    } finally {
        if (saved.env === undefined) delete process.env.MINDCRAFT_WORLD; else process.env.MINDCRAFT_WORLD = saved.env;
        settings.world_name = saved.set;
    }
});

test('Vanilla/Eyes/Topo: valid unique names, one shared chat model', () => {
    const names = Object.values(P).map(p => p.name);
    assert.deepEqual(names, ['Vanilla', 'Eyes', 'Topo']);
    for (const n of names) assert.ok(validateNameFormat(n).success, n);
    assert.equal(new Set(Object.values(P).map(p => p.model)).size, 1);
});

test('Vanilla and Eyes are plain Mindcraft: topography off and upstream prompts', () => {
    for (const p of [P.Vanilla, P.Eyes]) {
        assert.equal(p.cartography_enabled, false);
        for (const k of ['conversing', 'coding', 'saving_memory'])
            assert.doesNotMatch(p[k], /\$(TOPOGRAPHY|TOPO_GUIDE)/, `${p.name}.${k}`);
    }
});

test('Topo adds only topography: upstream prompts, no vision; only Eyes has vision', () => {
    assert.notEqual(P.Topo.cartography_enabled, false);
    assert.equal(P.Topo.topography_routing, true);
    assert.equal(P.Topo.topography_debug, true);
    for (const k of ['conversing', 'coding', 'saving_memory']) assert.equal(P.Topo[k], undefined);
    assert.equal(P.Vanilla.allow_vision, false);
    assert.equal(P.Topo.allow_vision, false);
    assert.equal(P.Eyes.allow_vision, true);
    assert.ok(P.Eyes.vision_model);
});
