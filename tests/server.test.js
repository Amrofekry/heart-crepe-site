import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeApp, notepad, onDisk } from '../server/dev.js';
import { customerPage, pageHeaders, robots } from '../server/pages.js';
import { isOpen, mobile, html, cairo } from '../assets/shared.js';

const CODE = 'activation-code-1';
const PIN = '739154';

function shop(start = Date.parse('2026-12-28T18:00:00Z'), options = {}) {
  const clock = { t: start };
  const app = nodeApp(null, { setupCode: CODE, now: () => clock.t, ...options });
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const raw = body instanceof Uint8Array;
    const res = await app.handle(new Request('https://shop.test' + path, {
      method, body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      headers: { 'x-hc': '1', cookie, ...headers },
    }));
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  const login = async (pin = PIN) => { const r = await call('POST', '/api/admin/login', { pin }); if (r.status === 200) cookie = r.headers.get('set-cookie').split(';')[0]; return r; };
  const setup = async () => { const r = await call('POST', '/api/admin/setup', { code: CODE, pin: PIN }); cookie = r.headers.get('set-cookie').split(';')[0]; return r; };
  return { app, clock, call, login, setup, as: (c) => { cookie = c; }, get cookie() { return cookie; } };
}
let n = 0;
const order = (over = {}) => ({
  key: `test-key-number-${++n}`, mode: 'delivery', zone: 'gate1', name: 'أحمد علي', phone: '01012345678', address: 'شارع العوضي عمارة 12',
  items: [{ id: 'fc-zinger', qty: 2, extras: ['ext-mozz'] }], ...over,
});

test('open or closed, in Cairo time and past midnight', () => {
  const late = { all: false, open: '12:00', close: '02:00' };
  // December in Cairo is UTC+2, July is UTC+3.
  assert.equal(isOpen(late, Date.parse('2026-12-27T23:30:00Z')), true, '01:30 is open');
  assert.equal(isOpen(late, Date.parse('2026-12-28T00:30:00Z')), false, '02:30 is closed');
  assert.equal(isOpen(late, Date.parse('2026-07-27T22:30:00Z')), true, '01:30 in summer time is open');
  assert.equal(isOpen(late, Date.parse('2026-07-27T23:30:00Z')), false, '02:30 in summer time is closed');
  assert.equal(isOpen(late, Date.parse('2026-12-28T09:59:00Z')), false);
  assert.equal(isOpen(late, Date.parse('2026-12-28T10:00:00Z')), true);
  assert.equal(isOpen({ all: true }, Date.parse('2026-12-27T23:30:00Z')), true);
  assert.equal(isOpen({ all: false, open: '10:00', close: '22:00' }, Date.parse('2026-12-27T23:30:00Z')), false);
  assert.equal(cairo(Date.parse('2026-12-27T22:30:00Z')).day, '2026-12-28');
});

test('Egyptian mobile numbers', () => {
  for (const ok of ['01012345678', '٠١٠١٢٣٤٥٦٧٨', '+20 101 234 5678', '00201012345678', '201012345678', '010-1234-5678']) assert.equal(mobile(ok), '+201012345678');
  for (const bad of ['', '0101234567', '01312345678', '0223456789', 'abc', '010123456789']) assert.equal(mobile(bad), null);
});

test('customer text is escaped', () => {
  assert.equal(String(html`<b>${'<img src=x onerror=alert(1)>"\''}</b>${[html`<i>${'&'}</i>`]}`), '<b>&lt;img src=x onerror=alert(1)&gt;&quot;&#39;</b><i>&amp;</i>');
});

test('the server prices the order, not the phone', async () => {
  const s = shop();
  const r = await s.call('POST', '/api/orders', order({ items: [{ id: 'fc-zinger', qty: 2, extras: ['ext-mozz'], unit: 1, price: 1 }] }));
  assert.equal(r.status, 201);
  assert.equal(r.data.subtotal, 2 * (9000 + 2000));
  assert.equal(r.data.fee, null, 'an unknown delivery fee stays unknown');
  assert.equal(r.data.status, 'new');
  const stale = await s.call('POST', '/api/orders', order({ subtotal: 5 }));
  assert.equal(stale.status, 409);
  assert.equal(stale.data.refresh, true);
});

test('the same order sent twice is saved once', async () => {
  const s = shop();
  const o = order();
  const a = await s.call('POST', '/api/orders', o), b = await s.call('POST', '/api/orders', o);
  assert.equal(a.data.token, b.data.token);
  assert.equal((await s.app.sql('SELECT COUNT(*) AS n FROM orders'))[0].n, 1);
});

test('bad orders are refused', async () => {
  const s = shop();
  const bad = async (over, status = 400) => assert.equal((await s.call('POST', '/api/orders', order(over))).status, status, JSON.stringify(over));
  await bad({ items: [] });
  await bad({ items: [{ id: 'fc-zinger', qty: 0 }] });
  await bad({ items: [{ id: 'fc-zinger', qty: 1.5 }] });
  await bad({ items: [{ id: 'fc-zinger', qty: -3 }] });
  await bad({ items: [{ id: 'nope', qty: 1 }] }, 409);
  await bad({ items: [{ id: 'app-1', qty: 1 }] }, 409);
  await bad({ items: [{ id: 'fc-zinger', qty: 1, extras: ['nope'] }] }, 409);
  await bad({ phone: '123' });
  await bad({ name: '' });
  await bad({ address: '' });
  await bad({ zone: 'mars' });
  await bad({ key: 'x' });
  assert.equal((await s.call('POST', '/api/orders', order({ mode: 'pickup', address: '' }))).status, 201);
  assert.equal((await s.call('POST', '/api/orders', order(), { 'x-hc': '' })).status, 403);
});

test('build your own crepe', async () => {
  const s = shop();
  const { byo } = (await s.call('GET', '/api/public')).data;
  const four = byo.fillings.slice(0, 4).map((f) => f.name), addon = byo.extras[0].name;
  const send = (line) => s.call('POST', '/api/orders', order({ items: [{ id: 'byo-crepe', qty: 1, ...line }] }));
  const ok = await send({ fillings: four, addon, spice: 'حار' });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.subtotal, 13000);
  assert.match(ok.data.items[0].detail, /حار/);
  assert.equal((await send({ fillings: four.slice(1), addon })).status, 409);
  assert.equal((await send({ fillings: [four[0], four[0], four[1], four[2]], addon })).status, 409);
  assert.equal((await send({ fillings: four })).status, 409);
});

test('login, wrong guesses and roles', async () => {
  const s = shop();
  assert.equal((await s.call('GET', '/api/admin/sync')).status, 401);
  assert.equal((await s.call('POST', '/api/admin/login', { pin: PIN })).status, 409);
  assert.equal((await s.call('POST', '/api/admin/setup', { code: 'wrong', pin: PIN })).status, 401);
  assert.equal((await s.call('POST', '/api/admin/setup', { code: CODE, pin: '123456' })).status, 400);
  assert.equal((await s.call('POST', '/api/admin/setup', { code: CODE, pin: '000000' })).status, 400);
  const set = await s.setup();
  assert.match(set.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Secure/);
  assert.equal((await s.call('GET', '/api/admin/sync')).status, 200);

  assert.equal((await s.call('POST', '/api/admin/pin', { role: 'staff', pin: '582903', current: 'nope12' })).status, 401);
  assert.equal((await s.call('POST', '/api/admin/pin', { role: 'staff', pin: PIN, current: PIN })).status, 400, 'both PINs may not match');
  assert.equal((await s.call('POST', '/api/admin/pin', { role: 'staff', pin: '582903', current: PIN })).status, 200);
  assert.equal((await s.login('582903')).data.role, 'staff');
  assert.equal((await s.call('GET', '/api/admin/sync')).status, 200);
  for (const [m, p, b] of [['GET', '/report?from=2026-01-01&to=2026-12-31'], ['GET', '/backup.json'], ['GET', '/orders'], ['GET', '/orders.csv?from=2026-01-01&to=2026-12-31'], ['POST', '/store', {}], ['POST', '/items', {}], ['POST', '/zones', {}], ['POST', '/pin', {}], ['POST', '/publish', {}], ['DELETE', '/items/fc-zinger']]) {
    assert.equal((await s.call(m, '/api/admin' + p, b)).status, 403, `${m} ${p}`);
  }
  s.as('');
  for (let i = 0; i < 5; i++) assert.equal((await s.login('999888')).status, 401);
  assert.equal((await s.login()).status, 429, 'locked after five wrong guesses, even with the right PIN');
  s.clock.t += 11 * 60_000;
  assert.equal((await s.login()).status, 200);
  await s.call('POST', '/api/admin/logout', {});
  assert.equal((await s.call('GET', '/api/admin/sync')).status, 401, 'the old cookie is dead after logout');
});

test('an order travels from customer to delivered', async () => {
  const s = shop();
  await s.setup();
  const placed = (await s.call('POST', '/api/orders', order())).data;
  const first = (await s.call('GET', '/api/admin/sync')).data;
  assert.equal(first.orders.length, 1);
  const { id } = first.orders[0];
  const step = (a, b = {}) => s.call('POST', `/api/admin/orders/${id}/${a}`, b);
  assert.equal((await step('out')).status, 409, 'cannot skip accepting');
  assert.equal((await step('accept', { minutes: 25 })).status, 400, 'the unknown delivery fee must be typed');
  assert.equal((await step('accept', { minutes: 25, fee: 2000 })).data.fee, 2000);
  assert.equal((await step('accept', { minutes: 25, fee: 2000 })).status, 409, 'second phone pressing accept is refused');
  assert.equal((await step('ready')).status, 409, 'ready is for pickup only');
  const seen = (await s.call('GET', `/api/orders/${placed.token}`)).data;
  assert.equal(seen.status, 'preparing');
  assert.equal(seen.eta, s.clock.t + 25 * 60_000);
  assert.equal(seen.phone, undefined, 'the tracking link never shows the phone or address');
  assert.equal(seen.address, undefined);
  assert.equal((await s.call('POST', `/api/orders/${placed.token}/cancel`, {})).status, 409, 'too late to cancel');
  assert.equal((await step('out')).status, 200);
  assert.equal((await step('undo')).data.status, 'preparing');
  await step('out');
  assert.equal((await step('done')).data.status, 'done');
  const changes = (await s.call('GET', `/api/admin/sync?since=${first.seq}`)).data;
  assert.equal(changes.orders.length, 1);
  assert.equal((await s.call('GET', `/api/admin/sync?since=${changes.seq}`)).data.orders.length, 0);
  await s.call('POST', '/api/orders', order());
  assert.equal((await s.call('GET', `/api/admin/sync?since=${changes.seq}`)).data.orders[0].visits, 1, 'a returning customer is recognised');
});

test('customer can cancel before the shop accepts', async () => {
  const s = shop();
  const o = (await s.call('POST', '/api/orders', order())).data;
  assert.equal((await s.call('POST', `/api/orders/${o.token}/cancel`, {})).data.status, 'cancelled');
  assert.equal((await s.call('GET', '/api/orders/' + 'a'.repeat(24))).status, 404);
});

test('sold out, price change and pause reach the customer at once', async () => {
  const s = shop();
  await s.setup();
  const rev = (await s.call('GET', '/api/public')).data.rev;
  await s.call('POST', '/api/admin/items/fc-zinger/on', { on: false });
  const r = await s.call('POST', '/api/orders', order());
  assert.equal(r.status, 409);
  assert.match(r.data.error, /زنجر/);
  assert.ok((await s.call('GET', '/api/public')).data.rev > rev);
  await s.call('POST', '/api/admin/items/fc-zinger', { on: true, price: 9500 });
  assert.equal((await s.call('POST', '/api/orders', order({ items: [{ id: 'fc-zinger', qty: 1 }] }))).data.subtotal, 9500);
  await s.call('POST', '/api/admin/pause', { paused: true });
  assert.equal((await s.call('POST', '/api/orders', order())).status, 423);
  await s.call('POST', '/api/admin/pause', { paused: false });
  await s.call('POST', '/api/admin/store', { hours: { all: false, open: '12:00', close: '02:00' } });
  s.clock.t = Date.parse('2026-12-28T01:00:00Z'); // 03:00 in Cairo
  assert.equal((await s.call('POST', '/api/orders', order())).status, 423);
});

test('zones: fee, minimum and switching off', async () => {
  const s = shop();
  await s.setup();
  const zones = (await s.call('GET', '/api/admin/config')).data.zones;
  zones[0].fee = 2500; zones[0].min = 30000; zones[1].on = false;
  assert.equal((await s.call('POST', '/api/admin/zones', { zones })).status, 200);
  const low = await s.call('POST', '/api/orders', order());
  assert.equal(low.status, 400);
  assert.match(low.data.error, /300/);
  assert.equal((await s.call('POST', '/api/orders', order({ items: [{ id: 'fc-zinger', qty: 4 }] }))).data.fee, 2500);
  assert.equal((await s.call('POST', '/api/orders', order({ zone: 'gate2' }))).status, 400);
});

test('reports count real delivered orders only', async () => {
  const s = shop();
  await s.setup();
  const finish = async (id) => { for (const [a, b] of [['accept', { minutes: 20, fee: 2000 }], ['out', {}], ['done', {}]]) await s.call('POST', `/api/admin/orders/${id}/${a}`, b); };
  await s.call('POST', '/api/orders', order());
  await finish(1);
  await s.call('POST', '/api/orders', order());
  await s.call('POST', '/api/admin/orders/2/cancel', { reason: 'خارج نطاق التوصيل' });
  await s.call('POST', '/api/admin/orders/test', {});
  await s.call('POST', '/api/tap', { kind: 'call' });
  const phone = await s.call('POST', '/api/admin/orders', { ...order({ phone: '', name: 'تليفون' }), items: [{ id: 'sw-nutella', qty: 1 }] });
  assert.equal(phone.data.source, 'phone');
  const r = (await s.call('GET', '/api/admin/report?from=2026-12-28&to=2026-12-28')).data;
  assert.deepEqual([r.orders, r.done, r.cancelled, r.sales, r.fees, r.web, r.taps.call], [3, 1, 1, 22000, 2000, 2, 1]);
  assert.equal(r.items[0].name, 'تشيكن زنجر');
  assert.equal(r.hours[20], 3);
});

test('spreadsheet export cannot carry a formula', async () => {
  const s = shop();
  await s.setup();
  await s.call('POST', '/api/orders', order({ name: '=HYPERLINK("http://evil")' }));
  const { data } = await s.call('GET', '/api/admin/orders.csv?from=2026-12-28&to=2026-12-28');
  assert.ok(data.includes(`"'=HYPERLINK(""http://evil"")"`));
});

test('publishing needs the code and confirmed prices', async () => {
  const s = shop();
  await s.setup();
  const publish = (code) => s.call('POST', '/api/admin/publish', { code, published: true });
  assert.equal((await publish('nope')).status, 401);
  assert.equal((await publish(CODE)).status, 400);
  const page = '<meta name="robots" content="noindex, nofollow"><script type="application/json" id="state"></script>';
  assert.match(customerPage(page, await s.app.publicState(), 'https://x.y'), /noindex/);
  await s.call('POST', '/api/admin/confirm-prices', {});
  for (const i of (await s.call('GET', '/api/admin/config')).data.items.filter((x) => x.confirm)) await s.call('POST', `/api/admin/items/${i.id}`, { price: 5000 });
  assert.equal((await publish(CODE)).status, 200);
  const live = customerPage(page, await s.app.publicState(), 'https://x.y');
  assert.ok(!live.includes('noindex') && live.includes('application/ld+json'));
  assert.match(robots(true), /Disallow: \/owner\//);
});

test('a price text cannot break out of the page', async () => {
  const s = shop();
  const state = await s.app.publicState();
  state.store.name = '</script><script>alert(1)</script>$&';
  const out = customerPage('<script type="application/json" id="state"></script>', state, 'https://x.y');
  assert.equal(out.match(/<script/g).length, 1);
  assert.equal(JSON.parse(/id="state">(.*)<\/script>/s.exec(out)[1]).store.name, state.store.name);
});

test('photos: only real images, served with their own type', async () => {
  const s = shop();
  await s.setup();
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const up = await s.call('POST', '/api/admin/photo', jpg);
  assert.equal(up.status, 201);
  assert.equal((await s.call('POST', '/api/admin/items/fc-zinger', { photo: up.data.photo })).status, 200);
  const res = await s.app.handle(new Request('https://shop.test/' + up.data.photo));
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), jpg);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal((await s.call('POST', '/api/admin/photo', new TextEncoder().encode('<svg onload=alert(1)>'))).status, 400);
  assert.equal((await s.call('POST', '/api/admin/items/fc-zinger', { photo: 'https://evil/x.png' })).status, 400);
});

test('old customer details are erased, totals stay', async () => {
  const s = shop();
  await s.setup();
  await s.call('POST', '/api/orders', order());
  s.clock.t += 89 * 86_400_000;
  await s.login();
  await s.call('GET', '/api/admin/sync');
  assert.equal((await s.app.sql('SELECT phone FROM orders'))[0].phone, '+201012345678');
  s.clock.t += 2 * 86_400_000;
  await s.call('GET', '/api/admin/sync');
  const o = (await s.app.sql('SELECT * FROM orders'))[0];
  assert.deepEqual([o.name, o.phone, o.address, o.subtotal], ['', '', '', 22000]);
});

test('a flood is slowed down', async () => {
  const s = shop();
  for (let i = 0; i < 3; i++) assert.equal((await s.call('POST', '/api/orders', order())).status, 201);
  assert.equal((await s.call('POST', '/api/orders', order())).status, 429, 'three waiting orders for one phone');
  for (let i = 0; i < 16; i++) await s.call('POST', '/api/orders', order({ phone: `0109999${String(1000 + i)}` }));
  assert.equal((await s.call('POST', '/api/orders', order({ phone: '01155555555' }))).status, 429);
  assert.equal((await s.call('POST', '/api/orders', order({ phone: '01155555555' }), { 'x-real-ip': '9.9.9.9' })).status, 201);
});

test('a new order wakes the owner phone with a valid signature', async () => {
  const sent = [], jobs = [];
  const s = shop(undefined, { fetch: async (url, init) => { sent.push([url, init]); return new Response('', { status: sent.length > 1 ? 410 : 201 }); }, waitUntil: (p) => jobs.push(p) });
  await s.setup();
  assert.equal((await s.call('POST', '/api/admin/push', { endpoint: 'https://evil.test/x' })).status, 400);
  await s.call('POST', '/api/admin/push', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' });
  const { key } = (await s.call('GET', '/api/admin/push')).data;
  await s.call('POST', '/api/orders', order());
  await Promise.all(jobs);
  const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec(sent[0][1].headers.authorization);
  assert.equal(k, key);
  const raw = (b) => Buffer.from(b, 'base64url');
  const pub = await crypto.subtle.importKey('raw', raw(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const [h, p, sig] = jwt.split('.');
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, raw(sig), Buffer.from(`${h}.${p}`)));
  assert.equal(JSON.parse(raw(p)).aud, 'https://fcm.googleapis.com');
  await s.call('POST', '/api/orders', order());
  await Promise.all(jobs);
  assert.equal((await s.app.sql('SELECT COUNT(*) AS n FROM push'))[0].n, 0, 'a dead subscription is removed');
});

test('the owner can check that this device really gets notifications', async () => {
  let status = 201;
  const sent = [];
  const s = shop(undefined, { fetch: async (url) => { sent.push(url); return new Response('', { status }); } });
  await s.setup();
  const mine = 'https://fcm.googleapis.com/fcm/send/mine', ring = (headers) => s.call('POST', '/api/admin/push/test', { endpoint: mine }, headers);
  await s.call('GET', '/api/admin/push');
  assert.equal((await ring()).status, 404, 'not registered yet');
  assert.equal(sent.length, 0, 'nothing is sent to an address the shop does not know');
  await s.call('POST', '/api/admin/push', { endpoint: mine });
  assert.equal((await ring({ cookie: '' })).status, 401);
  assert.equal((await ring()).status, 200);
  assert.deepEqual(sent, [mine]);
  status = 403;
  assert.equal((await ring()).status, 502, 'a refusal is shown, not hidden');
  status = 410;
  assert.equal((await ring()).status, 502);
  assert.equal((await ring()).status, 404, 'a dead address is forgotten');
});

test('a phone order without a number is also erased', async () => {
  const s = shop();
  await s.setup();
  const made = await s.call('POST', '/api/admin/orders', { ...order({ phone: '' }), key: undefined });
  assert.equal(made.status, 201);
  assert.equal(made.data.name, 'أحمد علي');
  s.clock.t += 91 * 86_400_000;
  await s.login();
  await s.call('GET', '/api/admin/sync?since=0');
  const row = (await s.app.sql('SELECT name, address, subtotal FROM orders WHERE id = ?', made.data.id))[0];
  assert.deepEqual([row.name, row.address], ['', '']);
  assert.equal(row.subtotal, made.data.subtotal);
});

// The dashboard asks for news every few seconds. Reading every old order each
// time would use up the free plan's daily reads and stop the shop.
test('checking for news never reads the whole order history', async () => {
  const s = shop();
  await s.setup();
  await s.call('POST', '/api/orders', order());
  await s.call('POST', '/api/orders', order());
  await s.call('GET', '/api/admin/sync?since=0'); // the once-a-day clean-up runs here
  const { sql } = s.app;
  const seen = [];
  s.app.sql = (q, ...p) => { seen.push([q, p]); return sql(q, ...p); };
  await s.call('GET', '/api/admin/sync?since=0');
  await s.call('GET', '/api/admin/sync?since=1');
  s.app.sql = sql;
  const plans = [];
  for (const [q, p] of seen.filter(([q]) => /^\s*SELECT/.test(q))) plans.push([q, (await sql('EXPLAIN QUERY PLAN ' + q, ...p)).map((r) => r.detail).join(' | ')]);
  assert.ok(plans.some(([q]) => q.includes('o.seq > ?')) && plans.some(([q]) => q.includes('o.day = ?')));
  for (const [q, plan] of plans) assert.doesNotMatch(plan, /^SCAN|\| SCAN/, q);
});

// Online, several servers answer at once and share one database.
test('two servers at once: no lost order, no lost edit, no double order', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hc-test-')), 'shop.db');
  const clock = Date.parse('2026-12-28T18:00:00Z');
  const memo = notepad();
  const servers = [1, 2, 3].map(() => nodeApp(file, { setupCode: CODE, now: () => clock, memo }));
  const send = async (n, path, body, cookie = '') => {
    const res = await servers[n % 3].handle(new Request('https://shop.test' + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'x-hc': '1', cookie, 'x-real-ip': `10.0.0.${n}` } }));
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const { cookie } = await send(0, '/api/admin/setup', { code: CODE, pin: PIN });

  const placed = await Promise.all(Array.from({ length: 9 }, (_, i) => send(i, '/api/orders', order({ phone: `0101234567${i}` }))));
  assert.deepEqual(placed.map((r) => r.status), Array(9).fill(201));
  assert.equal(new Set(placed.map((r) => r.data.no)).size, 9, 'every order has its own number');
  const seqs = (await servers[0].sql('SELECT seq FROM orders ORDER BY seq')).map((r) => r.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6, 7, 8, 9]);

  const same = order({ phone: '01112223334' });
  const twice = await Promise.all([send(0, '/api/orders', same), send(1, '/api/orders', same), send(2, '/api/orders', same)]);
  assert.equal(new Set(twice.map((r) => r.data.no)).size, 1, 'the same tap makes one order');

  const ids = ['fc-zinger', 'fc-strips', 'var-shawarma'];
  await Promise.all(ids.map((id, i) => send(i, `/api/admin/items/${id}/on`, { on: false }, cookie)));
  const items = await servers[1].get('items');
  assert.deepEqual(ids.map((id) => items.find((x) => x.id === id)?.on), [false, false, false], 'every switch was saved');

  const accept = await Promise.all([0, 1, 2].map((i) => send(i, '/api/admin/orders/1/accept', { minutes: 30, fee: 2000 }, cookie)));
  assert.deepEqual(accept.map((r) => r.status).sort(), [200, 409, 409], 'one phone accepts, the others are told');
});

test('a visitor cannot dodge the wrong-PIN lock by faking an address', async () => {
  const s = shop();
  await s.setup();
  let last;
  for (let i = 0; i < 7; i++) last = await s.call('POST', '/api/admin/login', { pin: '000111' }, { 'x-real-ip': '9.9.9.9', 'cf-connecting-ip': `1.1.1.${i}`, 'x-forwarded-for': `2.2.2.${i}` });
  assert.equal(last.status, 429);
});

test('yesterday\'s backup can be put back while the shop is open', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hc-test-')), 'shop.db.gz');
  const s = shop(undefined, { files: onDisk(file) });
  await s.setup();
  const first = (await s.call('POST', '/api/orders', order({ name: 'قبل النسخة' }))).data;
  await s.call('POST', `/api/admin/orders/${first.no}/accept`, { minutes: 30, fee: 2000 });
  const backup = readFileSync(file);
  for (let i = 0; i < 4; i++) await s.call('POST', '/api/orders', order({ phone: `0101111222${i}` }));
  const open = (await s.call('GET', '/api/admin/sync?since=0')).data.seq; // where an open dashboard has got to

  writeFileSync(file, backup);
  const next = nodeApp(null, { files: onDisk(file), setupCode: CODE, now: () => s.clock.t });
  const ask = async (path, body) => (await next.handle(new Request('https://shop.test' + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'x-hc': '1', cookie: s.cookie, 'x-real-ip': '7.7.7.7' } }))).json();
  const made = await ask('/api/orders', order({ name: 'بعد الرجوع' }));
  const seen = await ask('/api/admin/sync?since=' + open);
  assert.deepEqual(seen.orders.map((o) => o.name), ['قبل النسخة', 'بعد الرجوع'], 'the login still works and the new order is shown');
  assert.equal(seen.orders[1].id, made.no);
  assert.equal((await s.call('POST', '/api/orders', order({ phone: '01033334444' }))).status, 201, 'a server that was already running moves to the restored file');
  assert.equal((await s.app.sql('SELECT COUNT(*) AS n FROM orders'))[0].n, 3);
});

// The storage plan counts every save and every download.
test('an order costs four saves, and watching costs nothing', async () => {
  const disk = onDisk(join(mkdtempSync(join(tmpdir(), 'hc-test-')), 'shop.db')), used = { load: 0, save: 0 };
  const files = { load: (v) => { used.load++; return disk.load(v); }, save: (d, v) => { used.save++; return disk.save(d, v); } };
  const s = shop(undefined, { files });
  await s.setup();
  await s.call('GET', '/api/admin/sync?since=0');
  used.load = used.save = 0;
  const o = (await s.call('POST', '/api/orders', order())).data;
  await s.call('POST', `/api/admin/orders/${o.no}/accept`, { minutes: 30, fee: 2000 });
  await s.call('POST', `/api/admin/orders/${o.no}/out`, {});
  await s.call('POST', `/api/admin/orders/${o.no}/done`, {});
  for (let i = 0; i < 25; i++) {
    await s.call('GET', '/api/admin/sync?since=1');
    await s.call('GET', '/api/orders/' + o.token);
    await s.call('POST', '/api/tap', { kind: 'visit' }, { 'x-real-ip': '10.0.1.' + i });
  }
  assert.deepEqual(used, { load: 0, save: 4 });
  const { data: r } = await s.call('GET', '/api/admin/report?from=2026-12-28&to=2026-12-28');
  assert.equal(r.taps.visit, 25, 'visits are counted and saved with the report');
  assert.equal((await s.call('GET', '/api/admin/report?from=2026-12-28&to=2026-12-28')).data.taps.visit, 25, 'and never twice');
  assert.equal(used.save, 5);
});

test('storage trouble is reported, and nothing half-saved remains', async () => {
  const disk = onDisk(join(mkdtempSync(join(tmpdir(), 'hc-test-')), 'shop.db'));
  let broken = false;
  const s = shop(undefined, { files: { load: disk.load, save: (...a) => (broken ? Promise.reject(new Error('storage is down')) : disk.save(...a)) } });
  await s.setup();
  broken = true;
  const log = console.error; console.error = () => {};
  const body = order();
  assert.equal((await s.call('POST', '/api/orders', body)).status, 500);
  console.error = log;
  assert.equal((await s.app.sql('SELECT COUNT(*) AS n FROM orders'))[0].n, 0);
  broken = false;
  assert.equal((await s.call('POST', '/api/orders', body)).status, 201, 'the same order goes through later');
});

// ---------- customers who sign in with Google ----------
const CLIENT = '1234-shop.apps.googleusercontent.com';
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const rsa = () => crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify']);

// A shop whose "Google" is this test: same format, our own key.
async function googleShop(options = {}) {
  const pair = await rsa(), g = { asked: 0, kid: 'key-1', pair };
  const s = shop(undefined, {
    google: CLIENT, ...options,
    fetch: async (url) => {
      assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs');
      g.asked++;
      return new Response(JSON.stringify({ keys: [{ ...(await crypto.subtle.exportKey('jwk', g.pair.publicKey)), kid: g.kid }] }), { headers: { 'cache-control': 'public, max-age=20000' } });
    },
  });
  const token = async (claims = {}, { key = g.pair.privateKey, head = {} } = {}) => {
    const part = `${b64({ alg: 'RS256', kid: g.kid, typ: 'JWT', ...head })}.${b64({ iss: 'https://accounts.google.com', aud: CLIENT, sub: '1001', name: 'منى سمير', email: 'mona@example.test', exp: s.clock.t / 1000 + 3600, ...claims })}`;
    return `${part}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(part))).toString('base64url')}`;
  };
  const enter = async (claims) => {
    const r = await s.call('POST', '/api/google', { credential: await token(claims) }, { cookie: '' });
    return { ...r, cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const as = (cookie) => (method, path, body) => s.call(method, path, body, { cookie });
  return { ...s, g, token, enter, as };
}

test('without a Google client ID there is no sign-in at all', async () => {
  const s = shop();
  const state = (await s.call('GET', '/api/public')).data;
  assert.equal('google' in state, false);
  assert.equal((await s.call('POST', '/api/google', { credential: 'x' })).status, 404);
  assert.doesNotMatch(pageHeaders(true, state.google)['content-security-policy'], /google/);
  assert.match(pageHeaders(true, CLIENT)['content-security-policy'], /script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client;/);
  assert.doesNotMatch(pageHeaders(false)['content-security-policy'], /google/, 'the dashboard never talks to Google');
});

test('a signed-in customer finds their details and orders on another phone', async () => {
  const s = await googleShop();
  const first = await s.enter();
  assert.equal(first.status, 200);
  assert.deepEqual([first.data.signed, first.data.name, first.data.saved, first.data.orders], [true, 'منى سمير', null, []]);
  assert.match(first.headers.get('set-cookie'), /^hcu=[^;]+; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Strict; Secure$/);

  const one = await s.as(first.cookie)('POST', '/api/orders', order({ name: 'منى', phone: '01111111111' }));
  assert.equal(one.status, 201);
  assert.equal((await s.as(first.cookie)('POST', '/api/orders', order({ name: 'منى', phone: '01111111111', mode: 'pickup' }))).status, 201);
  await s.call('POST', '/api/orders', order({ phone: '01111111111' }));

  const other = await s.enter();
  assert.deepEqual(other.data.saved, { name: 'منى', phone: '+201111111111', zone: 'gate1', address: 'شارع العوضي عمارة 12' }, 'a pickup order keeps the delivery address');
  assert.deepEqual(other.data.orders.map((o) => o.no), [2, 1], 'an order sent without signing in is not added by its phone number');
  assert.equal(other.data.orders[1].token, one.data.token);
  assert.equal((await s.as(other.cookie)('GET', '/api/account')).data.orders.length, 2);

  const stranger = await s.enter({ sub: '2002' });
  assert.deepEqual([stranger.data.saved, stranger.data.orders], [null, []]);
  const kept = JSON.stringify([await s.app.sql('SELECT * FROM customers'), await s.app.sql('SELECT * FROM owned')]);
  assert.doesNotMatch(kept, /mona@|1001"/, 'neither the email nor Google\'s number is stored');
});

test('forged, foreign and old Google answers are refused', async () => {
  const s = await googleShop(), stranger = await rsa(), now = s.clock.t / 1000;
  const send = async (credential) => (await s.call('POST', '/api/google', { credential })).status;
  assert.equal(await send(await s.token()), 200);
  const bad = {
    'another website': s.token({ aud: '999-other.apps.googleusercontent.com' }),
    'another issuer': s.token({ iss: 'https://evil.test' }),
    'too old': s.token({ exp: now - 1 }),
    'no end': s.token({ exp: undefined }),
    'no person': s.token({ sub: undefined }),
    'wrong key': s.token({}, { key: stranger.privateKey }),
    'other method': s.token({}, { head: { alg: 'none' } }),
  };
  for (const [name, t] of Object.entries(bad)) assert.equal(await send(await t), 401, name);
  const [h, , sig] = (await s.token()).split('.');
  assert.equal(await send(`${h}.${b64({ iss: 'accounts.google.com', aud: CLIENT, sub: '2002', exp: now + 60 })}.${sig}`), 401, 'changed after signing');
  for (const t of ['', 'a.b.c', 'null.null.null', undefined, `${h}.${b64('null')}.${sig}`]) assert.equal(await send(t), 401, String(t));
  assert.equal((await s.call('POST', '/api/google', { credential: await s.token() }, { 'x-hc': '' })).status, 403, 'another website cannot sign anybody in');
});

test('a changed cookie is nobody, and an old one ends', async () => {
  const s = await googleShop();
  const { cookie } = await s.enter();
  const signed = async (c) => (await s.as(c)('GET', '/api/account')).data.signed;
  assert.equal(await signed(cookie), true);
  const [id, until, mac] = cookie.slice(4).split('.');
  assert.equal(await signed(`hcu=${'0'.repeat(64)}.${until}.${mac}`), false);
  assert.equal(await signed(`hcu=${id}.${+until + 1}.${mac}`), false);
  assert.equal(await signed(`hcu=${id}.${until}.${'0'.repeat(64)}`), false);
  assert.equal(await signed(''), false);
  assert.equal((await s.as(cookie)('GET', '/api/admin/config')).status, 401, 'a customer is never the owner');
  s.clock.t += 91 * 86_400_000;
  assert.equal(await signed(cookie), false);
});

test('Google\'s keys are kept, and a new key is found', async () => {
  const s = await googleShop();
  await s.enter(); await s.enter(); await s.enter();
  assert.equal(s.g.asked, 1);
  Object.assign(s.g, { kid: 'key-2', pair: await rsa() });
  assert.equal((await s.enter()).status, 401, 'asked less than a minute ago');
  s.clock.t += 61_000;
  assert.equal((await s.enter()).status, 200);
  assert.equal(s.g.asked, 2);
});

test('signing in costs no save, and an order still costs one', async () => {
  const file = onDisk(join(mkdtempSync(join(tmpdir(), 'hc-test-')), 'shop.db.gz'));
  let saves = 0;
  const s = await googleShop({ files: { load: file.load, save: (...a) => { saves++; return file.save(...a); } } });
  await s.enter(); // makes the tables and the signing key
  saves = 0;
  const { cookie } = await s.enter({ sub: '3003' });
  await s.as(cookie)('GET', '/api/account');
  assert.equal(saves, 0);
  await s.as(cookie)('POST', '/api/orders', order());
  assert.equal(saves, 1);
  await s.as(cookie)('POST', '/api/account/out', {});
  assert.equal(saves, 1);
});

test('a customer can delete the account, and unused ones are erased', async () => {
  const s = await googleShop();
  await s.setup();
  const count = async () => [(await s.app.sql('SELECT COUNT(*) AS n FROM customers'))[0].n, (await s.app.sql('SELECT COUNT(*) AS n FROM owned'))[0].n];
  const a = await s.enter(), b = await s.enter({ sub: '2002' });
  await s.as(a.cookie)('POST', '/api/orders', order({ phone: '01000000001' }));
  await s.as(b.cookie)('POST', '/api/orders', order({ phone: '01000000002' }));
  assert.deepEqual(await count(), [2, 2]);
  assert.equal((await s.as('')('POST', '/api/account/delete', {})).status, 401);
  const gone = await s.as(a.cookie)('POST', '/api/account/delete', {});
  assert.match(gone.headers.get('set-cookie'), /^hcu=; Path=\/; Max-Age=0;/);
  assert.deepEqual(await count(), [1, 1], 'only their own');
  assert.equal((await s.call('GET', '/api/admin/sync?since=0')).data.orders.length, 2, 'the shop still has both orders to cook');
  s.clock.t += 91 * 86_400_000;
  await s.login();
  await s.call('GET', '/api/admin/sync?since=0');
  assert.deepEqual(await count(), [0, 0]);
});

test('a backup made before customers could sign in still works', async () => {
  const s = await googleShop();
  await s.setup();
  await s.call('POST', '/api/orders', order());
  const { cookie } = await s.enter();
  // The file goes back to the way it was, while the server is running.
  await s.app.tx(async (sql) => {
    await sql('DROP TABLE customers');
    await sql('DROP TABLE owned');
    await sql("DELETE FROM kv WHERE k = 'secret'");
    await sql("UPDATE kv SET v = '1' WHERE k = 'schema'");
  });
  assert.equal((await s.call('GET', '/api/admin/sync?since=0')).data.orders.length, 1);
  assert.equal((await s.as(cookie)('GET', '/api/account')).data.signed, false);
  const again = await s.enter();
  assert.equal((await s.as(again.cookie)('POST', '/api/orders', order())).status, 201);
  assert.equal((await s.as(again.cookie)('GET', '/api/account')).data.orders.length, 1);
});
