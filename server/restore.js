// Puts one of the daily backups back in place of the shop's data.
//   node server/restore.js      shows the files in the storage
//   node server/restore.js 1    puts Monday's copy back (0 is Sunday, 6 is Saturday)
// Needs BLOB_READ_WRITE_TOKEN, so it runs where the site is built. See README.
import { get, list, put } from '@vercel/blob';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';

const name = process.env.DATA_NAME || 'shop', day = process.argv[2];
const options = { access: 'private', contentType: 'application/gzip' };

async function read(path) {
  const r = await get(path, { access: 'private', useCache: false });
  return r && { version: r.blob.etag, data: Buffer.from(await new Response(r.stream).arrayBuffer()) };
}
// Opens the file the way the site does. Shows counts only, never customer details.
function check(path, data) {
  const dir = mkdtempSync(join(tmpdir(), 'restore-'));
  try {
    writeFileSync(join(dir, 'shop.db'), gunzipSync(data));
    const db = new DatabaseSync(join(dir, 'shop.db'), { readOnly: true });
    const health = db.prepare('PRAGMA integrity_check').get().integrity_check;
    if (health !== 'ok') throw new Error(health);
    const { n, last } = db.prepare('SELECT COUNT(*) AS n, MAX(created) AS last FROM orders').get();
    db.close();
    console.log(`${path}: ${n} orders${last ? `, the last one at ${new Date(last).toISOString()}` : ''}`);
  } finally { rmSync(dir, { recursive: true }); }
}

if (day === undefined) {
  for (const b of (await list({ prefix: name })).blobs) console.log(b.uploadedAt.toISOString(), String(b.size).padStart(9), b.pathname);
} else {
  if (!/^[0-6]$/.test(day)) throw new Error('Choose a day from 0 (Sunday) to 6 (Saturday)');
  const from = `${name}-backup-${day}.db.gz`, to = `${name}.db.gz`;
  const backup = await read(from);
  if (!backup) throw new Error(`There is no ${from}`);
  check(from, backup.data);
  // Keep what is there now for a week, in case the restore was a mistake. If an
  // order arrives in between, the last step fails and nothing has changed.
  const now = await read(to);
  if (now) await put(`${name}-before-restore.db.gz`, now.data, { ...options, allowOverwrite: true, ttlDays: 7 });
  await put(to, backup.data, { ...options, ...(now ? { ifMatch: now.version } : { allowOverwrite: false }) });
  console.log(`${to} is now the copy from ${from}`);
}
