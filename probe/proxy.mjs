/**
 * Logging proxy for model traffic: the probe profiles point their chat model
 * `url` here. It forwards to the real API and records the `usage` object and
 * latency of every response, so tokens are measured the same way on both builds.
 *
 *   node probe/proxy.mjs --port 8099 --target https://api.deepseek.com/v1
 */
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function readKey(name) {
    if (process.env[name]) return process.env[name];
    for (const candidate of [path.join(process.cwd(), 'keys.json'), path.join(here, '..', 'keys.json')]) {
        if (!existsSync(candidate)) continue;
        try {
            const keys = JSON.parse(readFileSync(candidate, 'utf8'));
            if (keys[name]) return keys[name];
        } catch { /* ignore */ }
    }
    return null;
}

export function createProxy({ port = 8099, target = 'https://api.deepseek.com/v1', apiKey = null } = {}) {
    const records = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', async () => {
            const body = Buffer.concat(chunks);
            const started = Date.now();
            try {
                const headers = { 'Content-Type': 'application/json' };
                const key = apiKey || readKey('DEEPSEEK_API_KEY');
                if (key) headers.Authorization = `Bearer ${key}`;
                const response = await fetch(`${target}${req.url.replace(/^\/v1/, '')}`, {
                    method: req.method,
                    headers,
                    body: req.method === 'GET' ? undefined : body,
                });
                const text = await response.text();
                let payload = null;
                try { payload = JSON.parse(text); } catch { /* stream or error body */ }
                const usage = payload?.usage ?? null;
                records.push({
                    at: new Date().toISOString(),
                    ms: Date.now() - started,
                    model: payload?.model ?? null,
                    usage: usage ? {
                        prompt_tokens: usage.prompt_tokens ?? usage.input_tokens ?? null,
                        completion_tokens: usage.completion_tokens ?? usage.output_tokens ?? null,
                        total_tokens: usage.total_tokens ?? null,
                    } : null,
                });
                res.writeHead(response.status, {
                    'Content-Type': response.headers.get('content-type') || 'application/json',
                });
                res.end(text);
            } catch (error) {
                records.push({ at: new Date().toISOString(), ms: Date.now() - started, error: String(error?.message || error) });
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: { message: String(error?.message || error) } }));
            }
        });
    });
    return {
        records,
        listen() {
            return new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, '127.0.0.1', () => resolve(server.address().port));
            });
        },
        close() { try { server.close(); } catch { /* ignore */ } },
    };
}

if (process.argv[1] && process.argv[1].endsWith('proxy.mjs')) {
    const port = Number(process.argv[process.argv.indexOf('--port') + 1] || 8099);
    const targetIndex = process.argv.indexOf('--target');
    const target = targetIndex >= 0 ? process.argv[targetIndex + 1] : 'https://api.deepseek.com/v1';
    const proxy = createProxy({ port, target });
    const actual = await proxy.listen();
    console.log(`model proxy listening on http://127.0.0.1:${actual}/v1 -> ${target}`);
}
