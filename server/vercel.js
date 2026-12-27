// Vercel entry point. build.js packs it, with the customer page, into one file.
import { createClient } from '@libsql/client/web';
import { waitUntil } from '@vercel/functions';
import page from '../index.html';
import { App } from './app.js';
import { database } from './db.js';
import { site, viaNode } from './site.js';

const { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: authToken, SETUP_CODE: setupCode, VERCEL_PROJECT_PRODUCTION_URL: home } = process.env;
const app = url ? new App({ ...database(createClient({ url, authToken })), setupCode, waitUntil, contact: `https://${home || 'vercel.app'}` }) : null;

export default (rq, rs) => viaNode(rq, rs, `https://${rq.headers.host}`, (req) => site(app, page, req));
