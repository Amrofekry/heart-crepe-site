// Runs the same system on plain Node, for tests and for any ordinary server.
//   SETUP_CODE=... node server/dev.js [port] [database file]
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from './app.js';
import { TAKEN, database } from './db.js';
import { pageHeaders } from './pages.js';
import { site, viaNode } from './site.js';

// The same promises as the cloud storage, kept in a file on this computer.
const slow = () => new Promise((done) => setTimeout(done, 1 + Math.random() * 3));
export function onDisk(path) {
  const read = () => { const data = existsSync(path) && readFileSync(path); return data ? { data, version: createHash('sha1').update(data).digest('hex') } : null; };
  return {
    async load(version) { await slow(); const f = read(); return f?.version === version && f ? { version } : f; },
    async save(data, version) { await slow(); if (read()?.version !== version) throw new Error(TAKEN); writeFileSync(path, data); return read().version; },
  };
}
export function notepad(map = new Map()) { return { get: async (k) => map.get(k), set: async (k, v) => { map.set(k, v); } }; }

// Without a file name the data is thrown away at the end.
export function nodeApp(file, options = {}) {
  const memo = options.memo || notepad();
  const files = options.files || onDisk(file || join(mkdtempSync(join(tmpdir(), 'heart-crepe-')), 'shop.db.gz'));
  const db = database(files, memo);
  return new App({ ...db, memo, ...options });
}

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

export function serve(app, port) {
  return createServer(async (rq, rs) => {
    const origin = `http://${rq.headers.host}`, { pathname: path } = new URL(rq.url, origin);
    const send = (status, headers, body) => { rs.writeHead(status, headers); rs.end(body); };
    try {
      if (path === '/owner') return send(308, { location: '/owner/' });
      if (path === '/owner/') return send(200, pageHeaders(false), await readFile(join(root, 'owner/index.html')));
      const safe = normalize(path);
      if (/^\/(assets|owner)\/|^\/manifest\.webmanifest$/.test(safe)) return send(200, { 'content-type': types[extname(safe)] || 'application/octet-stream' }, await readFile(join(root, safe)));
      const page = await readFile(join(root, 'index.html'), 'utf8');
      await viaNode(rq, rs, origin, (req) => site(app, page, req));
    } catch (e) {
      send(e.code === 'ENOENT' ? 404 : 500, {}, '');
    }
  }).listen(port);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2]) || 8787;
  serve(nodeApp(process.argv[3], { setupCode: process.env.SETUP_CODE || 'test-code', google: process.env.GOOGLE_CLIENT_ID }), port);
  console.log(`http://localhost:${port}/  and  http://localhost:${port}/owner/`);
}
