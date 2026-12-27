// Prepares the site for Vercel (Build Output API): the public files, and one
// function for everything that needs the database.
import { build } from 'esbuild';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { pageHeaders } from './server/pages.js';

const out = '.vercel/output', fn = `${out}/functions/app.func`;
await rm(out, { recursive: true, force: true });
await mkdir(fn, { recursive: true });
await mkdir(`${out}/static`, { recursive: true });

// Only these are public. index.html is served by the function.
for (const f of ['assets', 'owner', 'manifest.webmanifest']) await cp(f, `${out}/static/${f}`, { recursive: true });

await build({
  entryPoints: ['server/vercel.js'], outfile: `${fn}/index.mjs`, bundle: true, minify: true,
  platform: 'node', format: 'esm', target: 'node24', loader: { '.html': 'text' },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const json = (file, data) => writeFile(file, JSON.stringify(data, null, 2));
await json(`${fn}/package.json`, { type: 'module' });
await json(`${fn}/.vc-config.json`, {
  runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false,
  regions: ['dub1'], // next to the storage
  // A trial copy can keep its data apart from the real shop: DATA_NAME=trial node build.js
  environment: { DATA_NAME: process.env.DATA_NAME || 'shop' },
  maxDuration: 30,
});
const cache = (value) => ({ 'cache-control': `public, ${value}` });
await json(`${out}/config.json`, {
  version: 3,
  routes: [
    { src: '^/owner$', status: 308, headers: { location: '/owner/' } },
    { src: '^/.*$', headers: { 'x-content-type-options': 'nosniff' }, continue: true },
    { src: '^/assets/fonts/.*$', headers: cache('max-age=31536000, immutable'), continue: true },
    { src: '^/assets/img/.*$', headers: cache('max-age=2592000'), continue: true },
    { src: '^/owner/(index\\.html)?$', headers: pageHeaders(false), dest: '/owner/index.html' },
    { src: '^/(index\\.html|robots\\.txt|api/.*|img/.*)?$', dest: '/app' },
    { handle: 'filesystem' },
    { src: '^/.*$', status: 404 },
  ],
});
console.log('Built .vercel/output');
