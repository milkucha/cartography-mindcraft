/**
 * Start/stop a throwaway Minecraft server and run console commands.
 *
 *   MC_TEST_JAVA=C:\path\to\java.exe
 *   MC_TEST_SERVER_JAR=C:\path\to\server-1.20.1.jar
 *
 * The harness never downloads a jar: those two are preconditions. The server
 * directory is created on first run and reused afterwards, so the world (and its
 * fixtures) survive restarts.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_LEVEL_TYPE = 'minecraft\\:normal';

export function javaPath() {
    return process.env.MC_TEST_JAVA || 'java';
}

export function jarPath() {
    const jar = process.env.MC_TEST_SERVER_JAR;
    if (!jar || !existsSync(jar))
        throw new Error('MC_TEST_SERVER_JAR must point at the Minecraft 1.20.1 server jar');
    return jar;
}

function writeIfMissing(file, text) {
    if (!existsSync(file))
        writeFileSync(file, text);
}

/**
 * Prepare a server directory. `seed` and `levelType` only apply when the world
 * is generated for the first time (no `world/` yet).
 */
export function prepareServer(dir, {
    seed = 'topography',
    levelType = DEFAULT_LEVEL_TYPE,
    port = 25565,
    viewDistance = 16,
    simulationDistance = 10,
    eulaAccepted = true,
    properties = null,
} = {}) {
    mkdirSync(dir, { recursive: true });
    const jar = path.join(dir, 'server.jar');
    if (!existsSync(jar))
        copyFileSync(jarPath(), jar);
    writeFileSync(path.join(dir, 'eula.txt'), `eula=${eulaAccepted ? 'true' : 'false'}\n`);
    const propertiesFile = path.join(dir, 'server.properties');
    if (!existsSync(propertiesFile)) {
        writeFileSync(propertiesFile, [
            `server-port=${port}`,
            'online-mode=false',
            'spawn-protection=0',
            'difficulty=peaceful',
            `view-distance=${viewDistance}`,
            `simulation-distance=${simulationDistance}`,
            'max-players=4',
            'motd=topography probe',
            'enable-status=true',
            'enable-rcon=false',
            'allow-nether=false',
            'allow-flight=true',
            'sync-chunk-writes=false',
            `level-seed=${seed}`,
            `level-type=${levelType}`,
            'level-name=world',
            'gamemode=creative',
        ].join('\n') + '\n');
    }
    // The port is set on every start, so a copied server directory can run on another port.
    {
        let text = readFileSync(propertiesFile, 'utf8');
        for (const [key, value] of Object.entries({ 'server-port': port, ...(properties || {}) })) {
            const line = new RegExp(`^${key}=.*$`, 'm');
            text = line.test(text) ? text.replace(line, `${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`;
        }
        writeFileSync(propertiesFile, text);
    }
    return jar;
}

/** A running server. `command()` writes a line to the server console. */
export class TestServer {
    constructor(child, { dir }) {
        this.child = child;
        this.dir = dir;
        this.log = [];
        this.exited = false;
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        const onData = (data) => {
            for (const line of String(data).split(/\r?\n/)) {
                if (!line) continue;
                this.log.push(line);
                if (this.log.length > 5000) this.log.shift();
                this._onLine?.(line);
            }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.once('exit', () => { this.exited = true; });
    }

    /** Resolve when a line matching `re` appears (also checks already-seen lines). */
    waitFor(re, timeoutMs = 120000) {
        const pattern = re instanceof RegExp ? re : new RegExp(re);
        for (const line of this.log) if (pattern.test(line)) return Promise.resolve(line);
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this._onLine = null;
                reject(new Error(`timeout waiting for ${pattern}; last log: ${this.log.slice(-10).join(' | ')}`));
            }, timeoutMs);
            timer.unref?.();
            this._onLine = (line) => {
                if (!pattern.test(line)) return;
                clearTimeout(timer);
                this._onLine = null;
                resolve(line);
            };
        });
    }

    command(line) {
        if (this.exited) throw new Error('server has exited');
        this.child.stdin.write(`${line}\n`);
    }

    /**
     * An entity's position from the server console (`data get entity <name> Pos`).
     * Only a line that arrives after the command counts; `null` after `timeoutMs`.
     */
    position(name, timeoutMs = 2000) {
        const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = new RegExp(
            `\\b${escaped} has the following entity data: \\[(-?[\\d.]+)d, (-?[\\d.]+)d, (-?[\\d.]+)d\\]`
        );
        try { this.command(`data get entity ${name} Pos`); } catch { return Promise.resolve(null); }
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                if (this._onLine === onLine) this._onLine = null;
                resolve(null);
            }, timeoutMs);
            timer.unref?.();
            const onLine = (line) => {
                const match = pattern.exec(line);
                if (!match) return;
                clearTimeout(timer);
                if (this._onLine === onLine) this._onLine = null;
                resolve({ x: Number(match[1]), y: Number(match[2]), z: Number(match[3]) });
            };
            this._onLine = onLine;
        });
    }

    /**
     * Send a console command and resolve with the first matching line that arrives
     * after it (the RegExp match array), or `null` after `timeoutMs`.
     */
    query(line, pattern, timeoutMs = 3000) {
        try { this.command(line); } catch { return Promise.resolve(null); }
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                if (this._onLine === onLine) this._onLine = null;
                resolve(null);
            }, timeoutMs);
            timer.unref?.();
            const onLine = (text) => {
                const match = pattern.exec(text);
                if (!match) return;
                clearTimeout(timer);
                if (this._onLine === onLine) this._onLine = null;
                resolve(match);
            };
            this._onLine = onLine;
        });
    }

    async stop(timeoutMs = 30000) {
        if (this.exited) return;
        try { this.command('stop'); } catch { /* already down */ }
        const done = new Promise(resolve => this.child.once('exit', resolve));
        const timer = new Promise(resolve => setTimeout(resolve, timeoutMs));
        await Promise.race([done, timer]);
        if (!this.exited) {
            try { this.child.kill(); } catch { /* ignore */ }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}

/**
 * Start a server in `dir`, creating the world on first use. Waits for
 * "Done (" so callers can talk to it.
 */
export async function startServer(dir, options = {}) {
    const jar = prepareServer(dir, options);
    const args = ['-Xmx2G', '-Xms1G', '-jar', jar, 'nogui'];
    const child = spawn(javaPath(), args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
    const server = new TestServer(child, { dir });
    await server.waitFor(/Done \(/, options.startTimeoutMs ?? 300000);
    return server;
}

/** Read the seed from level.dat if the server generated one (best effort). */
export function readSeed(dir) {
    const props = path.join(dir, 'server.properties');
    if (!existsSync(props)) return null;
    const match = readFileSync(props, 'utf8').match(/^level-seed=(.*)$/m);
    return match ? match[1] : null;
}
