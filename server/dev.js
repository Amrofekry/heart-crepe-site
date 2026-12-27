// Runs the same system on plain Node, for tests and for any ordinary server.
//   SETUP_CODE=... node server/dev.js [port] [database file]
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from './app.js';
import { database } from './db.js';
import { pageHeaders } from './pages.js';
import { site, viaNode } from './site.js';

// A SQLite file with the same few functions as the Turso client.
function fileClient(path) {
  const open = () => { const db = new DatabaseSync(path); db.exec('PRAGMA journal_mode = WAL'); return db; };
  const run = (db) => async ({ sql, args }) => {
    const q = db.prepare(sql), columns = q.columns().map((c) => c.name);
    return { columns, rows: q.all(...args).map((row) => columns.map((c) => row[c])) };
  };
  return {
    execute: run(open()),
    async transaction() {
      const db = open();
      try { db.exec('BEGIN IMMEDIATE'); } catch (e) { db.close(); throw e; }
      return { execute: run(db), commit: async () => db.exec('COMMIT'), close: () => db.close() };
    },
  };
}
// Without a file name the data is thrown away at the end.
export function nodeApp(file, options = {}) {
  return new App({ ...database(fileClient(file || join(mkdtempSync(join(tmpdir(), 'heart-crepe-')), 'shop.db'))), ...options });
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
  serve(nodeApp(process.argv[3], { setupCode: process.env.SETUP_CODE || 'test-code' }), port);
  console.log(`http://localhost:${port}/  and  http://localhost:${port}/owner/`);
}
