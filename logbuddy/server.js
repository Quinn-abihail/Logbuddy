// Zero-dependency Node server for local testing or hosts like Render/Railway.
// Serves /public and handles POST /api/generate.  Run: node server.js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from './lib/ai.js';
import { publicConfig } from './lib/auth.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(dir, 'public');

// Load .env if present (simple KEY=VALUE lines)
const envFile = path.join(dir, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json'
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/config') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(publicConfig(process.env)));
  }
  if (url.pathname === '/api/generate') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 100000) break; }
    let body = null;
    try { body = JSON.parse(raw || '{}'); } catch {}
    const out = await handle(body, process.env, req.headers);
    res.writeHead(out.status, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(out.body));
  }
  let file = path.normalize(path.join(pub, decodeURIComponent(url.pathname)));
  if (!file.startsWith(pub)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) file = path.join(pub, 'index.html');
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}).listen(process.env.PORT || 3000, () => console.log(`LogBuddy running on http://localhost:${process.env.PORT || 3000}`));
