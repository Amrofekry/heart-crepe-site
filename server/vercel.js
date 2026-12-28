// Vercel entry point. build.js packs it, with the customer page, into one file.
import { BlobPreconditionFailedError, get, put } from '@vercel/blob';
import { getCache, waitUntil } from '@vercel/functions';
import page from '../index.html';
import { App } from './app.js';
import { TAKEN, database } from './db.js';
import { site, viaNode } from './site.js';

const { BLOB_STORE_ID, BLOB_READ_WRITE_TOKEN, SETUP_CODE: setupCode, GOOGLE_CLIENT_ID: google = '', DATA_NAME: name, VERCEL_PROJECT_PRODUCTION_URL: home } = process.env;

// Vercel's Runtime Cache. If it forgets or is down, the site only gets a little slower.
const lasts = { version: 300, backup: 86_400, taps: 7 * 86_400 };
const memo = {
  get: async (k) => { try { return (await getCache().get(`heart-crepe:${name}:${k}`)) ?? undefined; } catch { return undefined; } },
  set: async (k, v) => { try { await getCache().set(`heart-crepe:${name}:${k}`, v, { ttl: lasts[k] }); } catch { /* see above */ } },
};

const access = 'private', contentType = 'application/gzip', path = `${name}.db.gz`;
const files = {
  async load(version) {
    const r = await get(path, { access, useCache: false, ifNoneMatch: version });
    if (!r) return null;
    return r.statusCode === 304 ? { version } : { version: r.blob.etag, data: Buffer.from(await new Response(r.stream).arrayBuffer()) };
  },
  async save(data, version) {
    const saved = await put(path, data, { access, contentType, ...(version ? { ifMatch: version } : { allowOverwrite: false }) }).catch((e) => {
      throw e instanceof BlobPreconditionFailedError || /already exists/.test(e.message) ? new Error(TAKEN) : e;
    });
    waitUntil(backup(data).catch(console.error));
    return saved.etag;
  },
};
// One copy a day, kept for a week: shop-backup-0 is Sunday.
async function backup(data) {
  const now = new Date(), day = now.toISOString().slice(0, 10);
  if ((await memo.get('backup')) === day) return;
  await memo.set('backup', day);
  await put(`${name}-backup-${now.getUTCDay()}.db.gz`, data, { access, contentType, allowOverwrite: true });
}

const app = BLOB_STORE_ID || BLOB_READ_WRITE_TOKEN
  ? new App({ ...database(files, memo, { trust: 1000 }), memo, setupCode, google: google.trim(), waitUntil, contact: `https://${home || 'vercel.app'}` })
  : null;

export default (rq, rs) => viaNode(rq, rs, `https://${rq.headers.host}`, (req) => site(app, page, req));
