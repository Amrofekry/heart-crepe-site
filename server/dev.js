// Runs the same system on plain Node, for tests and for any ordinary server.
//   SETUP_CODE=... node server/dev.js [port] [database file]
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from './app.js';
import { customerPage, pageHeaders, robots } from './pages.js';

export function nodeApp(file = ':memory:', options = {}) {
  const db = new DatabaseSync(file);
  const cache = new Map();
  const sql = (q, ...p) => {
    let s = cache.get(q);
    if (!s) cache.set(q, (s = db.prepare(q)));
    return s.all(...p);
  };
  const tx = (fn) => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return new App({ sql, tx, ...options });
}

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

export function serve(app, port) {
  return createServer(async (rq, rs) => {
    const origin = `http://${rq.headers.host}`;
    const url = new URL(rq.url, origin);
    const { pathname: path } = url;
    const send = (status, headers, body) => { rs.writeHead(status, headers); rs.end(body); };
    try {
      if (path.startsWith('/api/') || path.startsWith('/img/')) {
        const chunks = [];
        for await (const c of rq) chunks.push(c);
        const res = await app.handle(new Request(url, { method: rq.method, headers: rq.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
        return send(res.status, Object.fromEntries(res.headers), Buffer.from(await res.arrayBuffer()));
      }
      if (path === '/') {
        const state = app.publicState();
        return send(200, pageHeaders(state.store.published), customerPage(await readFile(join(root, 'index.html'), 'utf8'), state, origin));
      }
      if (path === '/robots.txt') return send(200, { 'content-type': 'text/plain' }, robots(app.publicState().store.published));
      if (path === '/owner') return send(301, { location: '/owner/' });
      if (path === '/owner/') return send(200, pageHeaders(false), await readFile(join(root, 'owner/index.html')));
      const safe = normalize(path);
      if (!/^\/(assets|owner)\/|^\/manifest\.webmanifest$/.test(safe)) return send(404, {}, '');
      return send(200, { 'content-type': types[extname(safe)] || 'application/octet-stream' }, await readFile(join(root, safe)));
    } catch (e) {
      send(e.code === 'ENOENT' ? 404 : 500, {}, '');
    }
  }).listen(port);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2]) || 8787;
  serve(nodeApp(process.argv[3] || ':memory:', { setupCode: process.env.SETUP_CODE || 'test-code' }), port);
  console.log(`http://localhost:${port}/  and  http://localhost:${port}/owner/`);
}
