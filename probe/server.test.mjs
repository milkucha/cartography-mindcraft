import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareServer } from './server.mjs';

function serverDir() {
    const dir = mkdtempSync(path.join(tmpdir(), 'probe-server-'));
    writeFileSync(path.join(dir, 'server.jar'), ''); // no jar copy
    return dir;
}
const portOf = dir => readFileSync(path.join(dir, 'server.properties'), 'utf8').match(/^server-port=(.*)$/m)[1];

test('prepareServer defaults to port 25565', () => {
    const dir = serverDir();
    try {
        prepareServer(dir);
        assert.equal(portOf(dir), '25565');
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('prepareServer sets the port on an existing server directory (a copied lane)', () => {
    const dir = serverDir();
    try {
        prepareServer(dir);
        prepareServer(dir, { port: 25566, properties: { difficulty: 'peaceful' } });
        assert.equal(portOf(dir), '25566');
        const text = readFileSync(path.join(dir, 'server.properties'), 'utf8');
        assert.equal(text.match(/^server-port=/gm).length, 1);
        assert.match(text, /^difficulty=peaceful$/m);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
