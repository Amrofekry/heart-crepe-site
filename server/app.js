// The whole back end: menu, orders, login, reports, photos.
// It needs a database (db.js) and nothing else, so the same code runs on
// Vercel (vercel.js) and on plain Node (dev.js).
import seed from '../assets/seed.js';
import { cairo, clock, isOpen, mobile, priceLine } from '../assets/shared.js';
import { googleUser } from './google.js';
import { pushKeys, sendPush, pushHostAllowed } from './push.js';

const MIN = 60_000, DAY = 86_400_000;
const SESSION_DAYS = 90;
const FLOW = {
  accept: { from: ['new'], to: 'preparing' },
  ready: { from: ['preparing'], to: 'ready', mode: 'pickup' },
  out: { from: ['preparing'], to: 'out', mode: 'delivery' },
  done: { from: ['ready', 'out'], to: 'done' },
  cancel: { from: ['new', 'preparing', 'ready', 'out'], to: 'cancelled' },
};
const ACTIVE = "('new','preparing','ready','out')";
const SETTINGS = ['store', 'zones', 'categories', 'items', 'extras', 'byo'];

// Raise SCHEMA when TABLES changes.
const SCHEMA = 2;
const TABLES = [
  'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT UNIQUE NOT NULL, key TEXT UNIQUE NOT NULL, seq INTEGER NOT NULL,
    created INTEGER NOT NULL, day TEXT NOT NULL, updated INTEGER NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL,
    mode TEXT NOT NULL, zone TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, address TEXT NOT NULL, note TEXT NOT NULL,
    items TEXT NOT NULL, subtotal INTEGER NOT NULL, fee INTEGER, eta INTEGER, reason TEXT NOT NULL DEFAULT '', log TEXT NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS orders_seq ON orders (seq)',
  'CREATE INDEX IF NOT EXISTS orders_day ON orders (day)',
  'CREATE INDEX IF NOT EXISTS orders_phone ON orders (phone)',
  'CREATE INDEX IF NOT EXISTS orders_status ON orders (status)',
  'CREATE INDEX IF NOT EXISTS orders_created ON orders (created)',
  'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, role TEXT NOT NULL, created INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS taps (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind))',
  'CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL, created INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS push (endpoint TEXT PRIMARY KEY, created INTEGER NOT NULL)',
  // Customers who chose to sign in, and which orders are theirs.
  `CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, zone TEXT NOT NULL, address TEXT NOT NULL, used INTEGER NOT NULL)`,
  'CREATE TABLE IF NOT EXISTS owned (id INTEGER PRIMARY KEY, customer TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS owned_customer ON owned (customer)',
];
// How many finished orders this customer had before this one.
const VISITS = "CASE WHEN o.phone = '' THEN 0 ELSE (SELECT COUNT(*) FROM orders p WHERE p.phone = o.phone AND p.status = 'done' AND p.id < o.id) END AS visits";

class Fail extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const need = (ok, message, status = 400) => { if (!ok) throw new Fail(status, message); };
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
const piasters = (v, message = 'السعر لازم يكون رقم') => {
  const n = Math.round(Number(v));
  need(v !== '' && v !== null && Number.isFinite(n) && n >= 0 && n <= 10_000_000, message);
  return n;
};
const token = () => {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_');
};
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const same = (a, b) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};
const reply = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

export class App {
  // sql(query, ...params) -> rows. tx(fn) runs fn(sql) alone: no other change can happen in between.
  // memo is a small shared notepad that may forget (see db.js).
  // google is the shop's client ID. Without it nobody sees a sign-in button.
  constructor({ sql, tx, memo, setupCode = '', google = '', now = Date.now, waitUntil = () => {}, contact = 'https://vercel.app', fetch: send = (...a) => fetch(...a) }) {
    Object.assign(this, { sql, tx, memo, setupCode, google, now, waitUntil, contact, send });
    this.hits = new Map();
    this.googleKeys = {};
  }

  // Creates the tables. Looked at every time, because a backup that was put back
  // may be older than this code. When nothing is missing it costs one small read.
  async ready() {
    if ((await this.get('schema').catch(() => undefined)) === SCHEMA) return;
    await this.tx(async (sql) => {
      for (const q of TABLES) await sql(q);
      for (const [k, v] of Object.entries(seed)) await sql('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO NOTHING', k, JSON.stringify(v));
      await sql('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', 'schema', JSON.stringify(SCHEMA));
    });
  }

  // Runs fn on a copy of the app that is tied to one transaction. Several
  // servers can run at once, so every change reads and writes under one lock.
  async change(fn) {
    let later;
    const out = await this.tx(async (sql) => {
      later = [];
      const inside = Object.assign(Object.create(this), { sql, after: (job) => later.push(job) });
      // A refusal is still saved, because wrong PIN guesses must be counted.
      try { return { value: await fn(inside) }; } catch (e) { if (e instanceof Fail) return { fail: e }; throw e; }
    });
    if (out.fail) throw out.fail;
    for (const job of later) this.waitUntil(Promise.resolve(job(this)).catch(console.error));
    return out.value;
  }

  async one(q, ...p) { return (await this.sql(q, ...p))[0]; }
  // Several settings in one read, so they always belong together.
  async many(...keys) {
    const rows = await this.sql(`SELECT k, v FROM kv WHERE k IN (${keys.map(() => '?')})`, ...keys);
    return Object.fromEntries(rows.map((r) => [r.k, JSON.parse(r.v)]));
  }
  async get(k) { return (await this.many(k))[k]; }
  set(k, v) { return this.sql('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v)); }
  async next() { const n = ((await this.get('seq')) || 0) + 1; await this.set('seq', n); return n; }
  // Saves a piece of the menu or settings and moves the revision, so open pages refresh.
  async save(k, v) { await this.set(k, v); await this.set('rev', ((await this.get('rev')) || 0) + 1); }

  // Counts attempts in memory. Enough to stop a script, invisible to a real customer.
  limit(name, max, windowMs, message) {
    const now = this.now();
    if (this.hits.size > 5000) this.hits.clear();
    const list = (this.hits.get(name) || []).filter((t) => t > now - windowMs);
    if (list.length >= max) throw new Fail(429, message);
    list.push(now);
    this.hits.set(name, list);
  }

  // ---------- what a customer may see ----------
  async publicState() {
    await this.ready();
    const { rev = 0, store, zones, categories, items, extras, byo } = await this.many('rev', ...SETTINGS);
    return {
      rev, now: this.now(), store, open: isOpen(store.hours, this.now()),
      zones: zones.filter((z) => z.on),
      categories,
      items: items.filter((i) => !i.hidden).map(({ hidden, confirm, ...i }) => (!store.published && confirm === 'unclear' ? { ...i, unsure: true } : i)),
      extras: extras.filter((e) => e.on).map(({ confirm, ...e }) => e),
      byo,
      ...(this.google ? { google: this.google } : {}),
    };
  }

  track(o) {
    return {
      token: o.token, no: o.id, status: o.status, mode: o.mode, zone: o.zone, created: o.created, eta: o.eta, reason: o.reason,
      items: JSON.parse(o.items), subtotal: o.subtotal, fee: o.fee,
    };
  }
  full(o) {
    const { items, log, key, ...rest } = o;
    return { ...rest, items: JSON.parse(items), log: JSON.parse(log) };
  }

  // ---------- creating an order ----------
  async readOrder(b, staff) {
    const { store, zones, ...menu } = await this.many('store', 'zones', 'items', 'extras', 'byo');
    need(Array.isArray(b.items) && b.items.length > 0, 'السلة فاضية');
    need(b.items.length <= 40, 'الطلب كبير جدًا، كلمنا تليفون');
    const items = b.items.map((line) => {
      const qty = Number(line.qty);
      need(Number.isInteger(qty) && qty >= 1 && qty <= 50, 'الكمية مش مظبوطة');
      const priced = priceLine(line, menu);
      if (priced.error) throw new Fail(409, priced.error, { refresh: true, id: priced.id });
      return { id: line.id, qty, unit: priced.unit, name: priced.name, detail: priced.detail, note: text(line.note, 140) };
    });
    const subtotal = items.reduce((s, i) => s + i.unit * i.qty, 0);

    const mode = b.mode === 'pickup' ? 'pickup' : 'delivery';
    need(store[mode], mode === 'pickup' ? 'الاستلام من الفرع متوقف حاليًا' : 'التوصيل متوقف حاليًا');
    let zone = '', fee = 0;
    if (mode === 'delivery') {
      const z = zones.find((x) => x.id === b.zone && x.on);
      need(z, 'اختار منطقة التوصيل');
      need(staff || subtotal >= z.min, `أقل طلب للتوصيل في ${z.name} هو ${z.min / 100} ج`);
      zone = z.name; fee = z.fee;
    }
    const name = text(b.name, 60), phone = mobile(b.phone), address = mode === 'delivery' ? text(b.address, 240) : '';
    need(name.length >= 2, 'اكتب الاسم');
    need(phone || (staff && !b.phone), 'رقم الموبايل مش صحيح. مثال: 01012345678');
    need(mode === 'pickup' || address.length >= 5, 'اكتب العنوان بالتفصيل عشان المندوب يوصلك');
    return { items, subtotal, mode, zone, fee, name, phone: phone || '', address, note: text(b.note, 240) };
  }

  async insert(o, source, key) {
    const now = this.now(), status = 'new';
    await this.sql(
      `INSERT INTO orders (token, key, seq, created, day, updated, status, source, mode, zone, name, phone, address, note, items, subtotal, fee, log)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      token(), key, await this.next(), now, cairo(now).day, now, status, source, o.mode, o.zone, o.name, o.phone, o.address, o.note,
      JSON.stringify(o.items), o.subtotal, o.fee, JSON.stringify([[status, now]]),
    );
    return this.one('SELECT * FROM orders WHERE key = ?', key);
  }

  async placeOrder(b, ip, customer) {
    const key = text(b.key, 60);
    need(/^[\w-]{16,60}$/.test(key), 'حدّث الصفحة وجرّب تاني');
    // The same tap sent twice on a weak connection returns the first order.
    const again = await this.one('SELECT * FROM orders WHERE key = ?', key);
    if (again) return this.track(again);

    const store = await this.get('store');
    if (store.paused) throw new Fail(423, store.pauseNote || 'وقفنا استقبال الطلبات شوية بسبب الضغط. جرّب بعد شوية أو كلمنا.');
    if (!isOpen(store.hours, this.now())) throw new Fail(423, 'المحل قافل دلوقتي');
    this.limit(`order:${ip}`, 20, 10 * MIN, 'طلبات كتير في وقت قصير. استنى شوية أو كلمنا تليفون.');
    const o = await this.readOrder(b, false);
    if (Number.isInteger(b.subtotal) && b.subtotal !== o.subtotal) throw new Fail(409, 'في سعر اتغير وانت بتطلب. راجع السلة وأكد تاني.', { refresh: true });
    const waiting = (await this.one("SELECT COUNT(*) AS n FROM orders WHERE phone = ? AND status = 'new'", o.phone)).n;
    if (waiting >= 3) throw new Fail(429, 'عندك 3 طلبات لسه مستنية التأكيد. كلمنا تليفون لو مستعجل.');

    const saved = await this.insert(o, 'web', key);
    if (customer) await this.keepCustomer(customer, o, b.zone, saved.id);
    this.after((app) => app.notify());
    return this.track(saved);
  }

  async move(id, action, b, by) {
    const o = await this.one('SELECT * FROM orders WHERE id = ?', id);
    need(o, 'الطلب مش موجود', 404);
    const log = JSON.parse(o.log);
    let to, fee = o.fee, eta = o.eta, reason = o.reason;
    if (action === 'undo') {
      need(log.length > 1 && o.status !== 'new', 'مفيش خطوة ترجع لها', 409);
      need(this.now() - o.updated < 30 * MIN, 'عدى وقت التراجع عن الخطوة دي', 409);
      log.pop();
      to = log.at(-1)[0];
      if (to !== 'cancelled') reason = '';
      if (to === 'new') eta = null;
    } else {
      const step = FLOW[action];
      need(step, 'خطوة مش معروفة');
      // Two phones pressed at once: the second one is told, nothing is changed twice.
      need(step.from.includes(o.status) && (!step.mode || step.mode === o.mode), 'حالة الطلب اتغيرت من جهاز تاني', 409);
      to = step.to;
      if (action === 'accept') {
        const minutes = Number(b.minutes);
        need(Number.isInteger(minutes) && minutes >= 5 && minutes <= 180, 'اختار وقت التحضير');
        if (o.mode === 'delivery') {
          if (b.fee !== undefined && b.fee !== null) fee = piasters(b.fee, 'اكتب رسوم التوصيل بالأرقام');
          need(fee !== null, 'اكتب رسوم التوصيل للطلب ده');
        }
        eta = this.now() + minutes * MIN;
      }
      if (action === 'cancel') { reason = text(b.reason, 120); need(reason, 'اختار سبب الإلغاء'); }
      log.push([to, this.now(), by]);
    }
    await this.sql('UPDATE orders SET status = ?, fee = ?, eta = ?, reason = ?, log = ?, updated = ?, seq = ? WHERE id = ?',
      to, fee, eta, reason, JSON.stringify(log), this.now(), await this.next(), id);
    return this.one('SELECT * FROM orders WHERE id = ?', id);
  }

  async notify() {
    const subs = await this.sql('SELECT endpoint FROM push');
    if (!subs.length) return;
    const keys = await this.vapid();
    await Promise.all(subs.map(async ({ endpoint }) => {
      try {
        const res = await sendPush(endpoint, keys, this.now(), this.contact, this.send);
        if (res.status === 404 || res.status === 410) await this.change((app) => app.sql('DELETE FROM push WHERE endpoint = ?', endpoint));
      } catch { /* the page itself still rings; a failed push must never fail an order */ }
    }));
  }
  async vapid() {
    const keys = await this.get('vapid');
    if (keys) return keys;
    // Two phones may ask at the same moment. The first key saved is the one both use.
    const made = await pushKeys();
    return this.change(async (app) => {
      const first = await app.get('vapid');
      if (!first) await app.set('vapid', made);
      return first || made;
    });
  }

  // ---------- customers who sign in with Google ----------
  // Signing in saves nothing. The name, phone and address are kept only with an
  // order, in the same save, because the storage plan has a monthly number of saves.
  async signIn(r) {
    need(this.google, 'مش موجود', 404);
    this.limit(`google:${r.ip}`, 60, 10 * MIN, 'محاولات كتير في وقت قصير. استنى شوية وجرّب تاني.');
    const user = await googleUser(this.body(r).credential, this.google, this.now(), this.googleKeys, this.send);
    need(user, 'جوجل ماأكدش الحساب. جرّب تاني.', 401);
    const part = `${await sha('google ' + user.sub)}.${this.now() + SESSION_DAYS * DAY}`;
    const cookie = `${part}.${await this.sign(part, await this.secret())}`;
    return reply(await this.account(part.split('.')[0], user.name), 200, { 'set-cookie': this.cookie(cookie, SESSION_DAYS * 86400, r.url, 'hcu') });
  }
  // The key that signs customers' cookies. Made once.
  async secret() {
    const kept = await this.get('secret');
    if (kept) return kept;
    const made = token() + token();
    return this.change(async (app) => {
      const first = await app.get('secret');
      if (!first) await app.set('secret', made);
      return first || made;
    });
  }
  async sign(part, secret) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret + this.setupCode), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(part)));
  }
  async customer(r) {
    const [, part, until, mac] = /(?:^|;\s*)hcu=([0-9a-f]{64}\.(\d+))\.([0-9a-f]{64})(?:;|$)/.exec(r.cookie) || [];
    const secret = part && this.google && Number(until) > this.now() && await this.get('secret');
    return secret && same(mac, await this.sign(part, secret)) ? part.split('.')[0] : null;
  }
  async account(id, name = '') {
    if (!id) return { signed: false };
    const saved = await this.one('SELECT name, phone, zone, address FROM customers WHERE id = ?', id);
    const orders = await this.sql('SELECT o.* FROM owned w JOIN orders o ON o.id = w.id WHERE w.customer = ? ORDER BY w.id DESC LIMIT 10', id);
    return { signed: true, name, saved: saved || null, orders: orders.map((o) => this.track(o)) };
  }
  async keepCustomer(id, o, zone, order) {
    // Picking an order up from the shop keeps the address of the last delivery.
    await this.sql(
      `INSERT INTO customers (id, name, phone, zone, address, used) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, phone = excluded.phone, used = excluded.used,
         zone = CASE WHEN excluded.address = '' THEN zone ELSE excluded.zone END,
         address = CASE WHEN excluded.address = '' THEN address ELSE excluded.address END`,
      id, o.name, o.phone, o.address ? zone : '', o.address, this.now(),
    );
    await this.sql('INSERT INTO owned (id, customer) VALUES (?, ?)', order, id);
  }

  // ---------- login ----------
  async pinHash(pin, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin + this.setupCode), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 10_000 }, base, 256));
  }
  checkPin(pin) {
    need(typeof pin === 'string' && pin.length >= 6 && pin.length <= 64, 'الرقم السري 6 خانات على الأقل');
    need(!/^(.)\1+$/.test(pin) && !'0123456789876543210'.includes(pin), 'الرقم ده سهل يتخمن. اختار غيره.');
  }
  async setPin(role, pin) {
    this.checkPin(pin);
    const pins = (await this.get('pins')) || {};
    for (const [other, p] of Object.entries(pins)) {
      if (other !== role && same(p.hash, await this.pinHash(pin, p.salt))) throw new Fail(400, 'لازم رقم المالك يكون غير رقم الكاشير');
    }
    const salt = token();
    pins[role] = { salt, hash: await this.pinHash(pin, salt) };
    await this.set('pins', pins);
    await this.sql('DELETE FROM sessions WHERE role = ?', role);
  }
  // Wrong guesses are stored, so restarting the server does not reset the lock.
  async guarded(ip, check) {
    const now = this.now();
    const fails = ((await this.get('fails')) || []).filter((f) => f[0] > now - 60 * MIN);
    need(fails.filter((f) => f[1] === ip && f[0] > now - 10 * MIN).length < 5 && fails.length < 30, 'محاولات غلط كتير. استنى 10 دقايق وجرّب تاني.', 429);
    const result = await check();
    if (!result) { await this.set('fails', [...fails, [now, ip]]); return null; }
    if (fails.length) await this.set('fails', fails.filter((f) => f[1] !== ip));
    return result;
  }
  async newSession(role, url) {
    const t = token();
    await this.sql('INSERT INTO sessions (id, role, created) VALUES (?, ?, ?)', await sha(t), role, this.now());
    return reply({ role }, 200, { 'set-cookie': this.cookie(t, SESSION_DAYS * 86400, url) });
  }
  cookie(value, age, url, name = 'hc') {
    return `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}`;
  }
  async who(r) {
    const t = /(?:^|;\s*)hc=([\w-]+)/.exec(r.cookie)?.[1];
    if (!t) return null;
    return (await this.one('SELECT id, role FROM sessions WHERE id = ? AND created > ?', await sha(t), this.now() - SESSION_DAYS * DAY)) || null;
  }

  // Old orders keep their numbers for reports and lose the customer's details.
  async forgetOldCustomers(today) {
    const before = this.now() - (await this.get('store')).keepDays * DAY;
    await this.sql("UPDATE orders SET name = '', phone = '', address = '', note = '' WHERE created < ? AND (name <> '' OR phone <> '' OR address <> '' OR note <> '')", before);
    await this.sql('DELETE FROM customers WHERE used < ?', before);
    await this.sql('DELETE FROM owned WHERE id IN (SELECT id FROM orders WHERE created < ?)', before);
    await this.sql('DELETE FROM sessions WHERE created < ?', this.now() - SESSION_DAYS * DAY);
    await this.set('purged', today);
    await this.saveTaps();
  }

  // Page visits and taps are counted on the notepad and saved together, because
  // the storage plan has a monthly number of saves. They are statistics only.
  async tapped(kind) {
    const taps = (await this.memo.get('taps')) || {}, key = `${cairo(this.now()).day} ${kind}`;
    await this.memo.set('taps', { ...taps, [key]: (taps[key] || 0) + 1 });
  }
  async saveTaps() {
    const taps = Object.entries((await this.memo.get('taps')) || {});
    if (!taps.length) return;
    for (const [key, n] of taps) await this.sql('INSERT INTO taps (day, kind, n) VALUES (?, ?, ?) ON CONFLICT (day, kind) DO UPDATE SET n = n + excluded.n', ...key.split(' '), n);
    this.after(() => this.memo.set('taps', {}));
  }

  async report(from, to) {
    const rows = await this.sql("SELECT created, status, source, mode, items, subtotal, fee, reason, phone FROM orders WHERE day >= ? AND day <= ? AND source <> 'test'", from, to);
    const r = { from, to, orders: rows.length, done: 0, cancelled: 0, sales: 0, fees: 0, delivery: 0, pickup: 0, web: 0, items: {}, hours: Array(24).fill(0), reasons: {}, taps: {} };
    for (const o of rows) {
      r.hours[cairo(o.created).hour]++;
      if (o.source === 'web') r.web++;
      if (o.status === 'cancelled') { r.cancelled++; r.reasons[o.reason] = (r.reasons[o.reason] || 0) + 1; continue; }
      if (o.status !== 'done') continue;
      r.done++; r.sales += o.subtotal; r.fees += o.fee || 0; r[o.mode]++;
      for (const i of JSON.parse(o.items)) {
        const t = r.items[i.name] ||= { qty: 0, sales: 0 };
        t.qty += i.qty; t.sales += i.qty * i.unit;
      }
    }
    r.items = Object.entries(r.items).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.qty - a.qty).slice(0, 20);
    for (const t of await this.sql('SELECT kind, SUM(n) AS n FROM taps WHERE day >= ? AND day <= ? GROUP BY kind', from, to)) r.taps[t.kind] = t.n;
    return r;
  }

  async csv(from, to) {
    const rows = await this.sql("SELECT * FROM orders WHERE day >= ? AND day <= ? AND source <> 'test' ORDER BY id", from, to);
    // A leading = + - @ would run as a formula when the file is opened in Excel.
    const cell = (v) => `"${String(v ?? '').replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"`;
    const head = ['رقم الطلب', 'اليوم', 'الساعة', 'الحالة', 'النوع', 'المنطقة', 'الاسم', 'الموبايل', 'العنوان', 'الأصناف', 'المجموع', 'التوصيل', 'الإجمالي', 'سبب الإلغاء'];
    const body = rows.map((o) => [
      o.id, o.day, clock(o.created), o.status, o.mode, o.zone, o.name, o.phone.replace('+2', ''), o.address,
      JSON.parse(o.items).map((i) => `${i.qty}x ${i.name}${i.detail ? ` (${i.detail})` : ''}`).join(' / '),
      o.subtotal / 100, (o.fee ?? 0) / 100, (o.subtotal + (o.fee ?? 0)) / 100, o.reason,
    ].map(cell).join(','));
    return '\ufeff' + [head.map(cell).join(','), ...body].join('\r\n');
  }

  // ---------- editing ----------
  async editItem(id, b) {
    const { items, categories } = await this.many('items', 'categories');
    let item = items.find((i) => i.id === id);
    const fresh = !item;
    if (fresh) item = { id: 'i-' + token().slice(0, 10), cat: '', name: '', desc: '', price: null, on: true, hidden: false, spice: false, extras: false, photo: '', confirm: null };
    if ('name' in b) item.name = text(b.name, 80);
    if ('desc' in b) item.desc = text(b.desc, 240);
    if ('cat' in b) { need(categories.some((c) => c.id === b.cat), 'اختار القسم'); item.cat = b.cat; }
    if ('price' in b) { item.price = b.price === null ? null : piasters(b.price); item.confirm = item.price === null ? 'unclear' : null; }
    if ('photo' in b) { need(b.photo === '' || /^img\/[\w-]+$/.test(b.photo), 'الصورة مش مظبوطة'); item.photo = b.photo; }
    for (const k of ['on', 'hidden', 'spice', 'extras']) if (k in b) item[k] = !!b[k];
    need(item.name && item.cat, 'اكتب اسم الصنف واختار القسم');
    if (fresh) items.push(item);
    await this.save('items', items);
    return item;
  }

  async editStore(b) {
    const s = await this.get('store');
    if ('name' in b) { s.name = text(b.name, 60); need(s.name, 'اكتب اسم المحل'); }
    if ('tagline' in b) s.tagline = text(b.tagline, 60);
    if ('area' in b) s.area = text(b.area, 80);
    if ('address' in b) { s.address = text(b.address, 200); need(s.address, 'اكتب العنوان'); }
    if ('maps' in b) { need(/^https:\/\/(maps\.app\.goo\.gl|goo\.gl|(www\.)?google\.[a-z.]+|maps\.google\.[a-z.]+)\//.test(b.maps), 'حط لينك من خرائط جوجل'); s.maps = text(b.maps, 500); }
    if ('phones' in b) {
      s.phones = (Array.isArray(b.phones) ? b.phones : []).filter((p) => text(p, 20)).map((p) => mobile(p)).slice(0, 3);
      need(s.phones.length && s.phones.every(Boolean), 'راجع أرقام التليفون');
    }
    if ('whatsapp' in b) { s.whatsapp = mobile(b.whatsapp); need(s.whatsapp, 'راجع رقم الواتساب'); }
    if ('hours' in b) {
      const h = b.hours || {};
      const ok = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
      need(h.all || (ok(h.open) && ok(h.close)), 'راجع مواعيد الفتح والقفل');
      s.hours = { all: !!h.all, open: ok(h.open) ? h.open : s.hours.open, close: ok(h.close) ? h.close : s.hours.close };
    }
    if ('paused' in b) s.paused = !!b.paused;
    if ('pauseNote' in b) s.pauseNote = text(b.pauseNote, 140);
    for (const k of ['delivery', 'pickup']) if (k in b) s[k] = !!b[k];
    need(s.delivery || s.pickup, 'لازم التوصيل أو الاستلام يكون شغال');
    if ('keepDays' in b) { const n = Number(b.keepDays); need(Number.isInteger(n) && n >= 7 && n <= 730, 'عدد الأيام من 7 لـ 730'); s.keepDays = n; }
    await this.save('store', s);
    return s;
  }

  // ---------- routes ----------
  async handle(req) {
    try {
      const url = new URL(req.url), { method } = req;
      const r = {
        method, url, path: url.pathname,
        // Set by the host. A visitor cannot change it, so it is safe for counting wrong guesses.
        ip: req.headers.get('x-real-ip') || 'local',
        cookie: req.headers.get('cookie') || '',
        data: method === 'GET' ? null : new Uint8Array(await req.arrayBuffer()),
      };
      await this.ready();
      if (method === 'GET') return await this.route(r);
      // A form on another website cannot send this header, so it cannot act as the owner.
      need(req.headers.get('x-hc') === '1', 'طلب مرفوض', 403);
      // Asks Google for its keys, so it must not hold up other changes.
      if (r.path === '/api/google') return await this.signIn(r);
      return await this.change((app) => app.route(r));
    } catch (e) {
      if (e instanceof Fail) return reply({ error: e.message, ...e.extra }, e.status);
      console.error(e);
      return reply({ error: 'حصلت مشكلة عندنا. جرّب تاني بعد شوية.' }, 500);
    }
  }

  body(r) {
    need(r.data.length <= 60_000, 'الطلب كبير جدًا', 413);
    let b;
    try { b = JSON.parse(new TextDecoder().decode(r.data) || '{}'); } catch { throw new Fail(400, 'بيانات مش مفهومة'); }
    need(b && typeof b === 'object' && !Array.isArray(b), 'بيانات مش مفهومة');
    return b;
  }

  async route(r) {
    const { method, path, ip } = r;
    const is = (m, p) => method === m && path === p;

    if (method === 'GET' && path.startsWith('/img/')) {
      const photo = await this.one('SELECT type, data FROM photos WHERE id = ?', path.slice(5));
      return photo ? new Response(photo.data, { headers: { 'content-type': photo.type, 'cache-control': 'public, max-age=31536000, s-maxage=31536000, immutable' } }) : new Response('', { status: 404 });
    }
    if (is('GET', '/api/public')) return reply(await this.publicState());
    if (is('POST', '/api/orders')) return reply(await this.placeOrder(this.body(r), ip, await this.customer(r)), 201);
    if (is('GET', '/api/account')) return reply(await this.account(await this.customer(r)));
    if (is('POST', '/api/account/out') || is('POST', '/api/account/delete')) {
      if (path.endsWith('/delete')) {
        const id = await this.customer(r);
        need(id, 'سجل دخولك تاني', 401);
        await this.sql('DELETE FROM customers WHERE id = ?', id);
        await this.sql('DELETE FROM owned WHERE customer = ?', id);
      }
      return reply({ signed: false }, 200, { 'set-cookie': this.cookie('', 0, r.url, 'hcu') });
    }
    if (is('POST', '/api/tap')) {
      const { kind } = this.body(r);
      need(['call', 'whatsapp', 'directions', 'visit'].includes(kind), 'نوع مش معروف');
      this.limit(`tap:${ip}`, 30, MIN, 'كتير');
      await this.tapped(kind);
      return reply({ ok: true });
    }
    let m = /^\/api\/orders\/([\w-]{20,40})(\/cancel)?$/.exec(path);
    if (m) {
      const o = await this.one('SELECT * FROM orders WHERE token = ?', m[1]);
      need(o, 'الطلب مش موجود', 404);
      if (method === 'GET' && !m[2]) return reply(this.track(o));
      if (method === 'POST' && m[2]) {
        need(o.status === 'new', 'المطعم بدأ في طلبك. كلمنا تليفون لو عايز تلغيه.', 409);
        return reply(this.track(await this.move(o.id, 'cancel', { reason: 'العميل لغى الطلب' }, 'customer')));
      }
    }
    if (path.startsWith('/api/admin/')) return this.admin(r, path.slice(10));
    throw new Fail(404, 'مش موجود');
  }

  async admin(r, path) {
    const { method, url, ip } = r;
    const is = (m, p) => method === m && path === p;
    if (is('POST', '/login')) {
      const { pin } = this.body(r);
      const pins = (await this.get('pins')) || {};
      need(pins.owner, 'لازم تفعّل اللوحة الأول بكود التفعيل', 409);
      const role = await this.guarded(ip, async () => {
        for (const name of ['owner', 'staff']) if (pins[name] && same(pins[name].hash, await this.pinHash(String(pin ?? ''), pins[name].salt))) return name;
        return null;
      });
      need(role, 'الرقم السري غلط', 401);
      return this.newSession(role, url);
    }
    // First start, or a forgotten PIN: needs the activation code kept by the developer.
    if (is('POST', '/setup')) {
      const { code, pin } = this.body(r);
      this.checkPin(pin);
      need(await this.guarded(ip, () => this.codeOk(code)), 'كود التفعيل غلط', 401);
      await this.setPin('owner', pin);
      return this.newSession('owner', url);
    }
    const me = await this.who(r);
    if (is('GET', '/me')) return reply({ role: me?.role || null, ready: !!(await this.get('pins'))?.owner });
    need(me, 'سجل دخولك تاني', 401);
    if (is('POST', '/logout')) {
      await this.sql('DELETE FROM sessions WHERE id = ?', me.id);
      return reply({ ok: true }, 200, { 'set-cookie': this.cookie('', 0, url) });
    }

    // Both the owner and the cashier.
    if (is('GET', '/sync')) {
      const today = cairo(this.now()).day;
      // The counter is read before the orders: an order saved in between is
      // sent again next time, and never missed.
      const { purged, seq = 0, rev = 0 } = await this.many('purged', 'seq', 'rev');
      if (purged !== today) await this.change((app) => app.forgetOldCustomers(today));
      let since = Number(url.searchParams.get('since')) || 0;
      if (since > seq) since = 0; // a backup was put back, so this page starts again
      const orders = since && since === seq ? [] : since
        ? await this.sql(`SELECT o.*, ${VISITS} FROM orders o WHERE o.seq > ? ORDER BY o.seq`, since)
        : await this.sql(`SELECT o.*, ${VISITS} FROM orders o WHERE o.status IN ${ACTIVE} OR o.day = ? ORDER BY o.id`, today);
      return reply({ now: this.now(), seq, rev, orders: orders.map((o) => this.full(o)) });
    }
    if (is('GET', '/config')) {
      const { pins, ...c } = await this.many('rev', 'pins', ...SETTINGS);
      return reply({ rev: 0, ...c, role: me.role, staffPin: !!pins?.staff });
    }
    if (is('POST', '/orders')) {
      const b = this.body(r);
      const o = await this.readOrder(b, true);
      return reply(this.full(await this.insert(o, 'phone', token())), 201);
    }
    if (is('POST', '/orders/test')) {
      const item = (await this.get('items')).find((i) => i.on && !i.hidden && !i.byo && i.price);
      need(item, 'مفيش أصناف متاحة');
      const o = { items: [{ id: item.id, qty: 1, unit: item.price, name: item.name, detail: item.spice ? 'حار' : '', note: '' }], subtotal: item.price, mode: 'pickup', zone: '', fee: 0, name: 'طلب تجريبي', phone: '', address: '', note: 'ده طلب للتجربة ومش بيتحسب في التقارير' };
      const saved = await this.insert(o, 'test', token());
      this.after((app) => app.notify());
      return reply(this.full(saved), 201);
    }
    let m = /^\/orders\/(\d+)\/(accept|ready|out|done|cancel|undo)$/.exec(path);
    if (m && method === 'POST') return reply(this.full(await this.move(+m[1], m[2], this.body(r), me.role)));
    m = /^\/(items|extras)\/([\w-]+)\/on$/.exec(path);
    if (m && method === 'POST') {
      const { on } = this.body(r);
      const list = await this.get(m[1]);
      const entry = list.find((x) => x.id === m[2]);
      need(entry, 'مش موجود', 404);
      entry.on = !!on;
      await this.save(m[1], list);
      return reply(entry);
    }
    if (is('POST', '/byo/on')) {
      const { list, name, on } = this.body(r);
      const byo = await this.get('byo');
      const entry = ['fillings', 'extras'].includes(list) && byo[list].find((x) => x.name === name);
      need(entry, 'مش موجود', 404);
      entry.on = !!on;
      await this.save('byo', byo);
      return reply(byo);
    }
    if (is('POST', '/pause')) {
      const { paused, note } = this.body(r);
      return reply(await this.editStore({ paused, pauseNote: note ?? '' }));
    }
    if (is('GET', '/push')) return reply({ key: (await this.vapid()).pub });
    if (is('POST', '/push')) {
      const { endpoint } = this.body(r);
      need(pushHostAllowed(endpoint), 'الجهاز ده مش مدعوم');
      await this.sql('INSERT INTO push (endpoint, created) VALUES (?, ?) ON CONFLICT (endpoint) DO NOTHING', endpoint, this.now());
      await this.sql('DELETE FROM push WHERE endpoint NOT IN (SELECT endpoint FROM push ORDER BY created DESC LIMIT 10)');
      return reply({ ok: true });
    }
    // Rings this one device, so the owner knows today that tomorrow's order will be heard.
    if (is('POST', '/push/test')) {
      const endpoint = String(this.body(r).endpoint), keys = await this.get('vapid');
      this.limit(`push:${ip}`, 6, MIN, 'استنى دقيقة وجرّب تاني.');
      need(keys && await this.one('SELECT endpoint FROM push WHERE endpoint = ?', endpoint), 'الجهاز ده مش متسجّل. فعّل الإشعارات الأول.', 404);
      const { status } = await sendPush(endpoint, keys, this.now(), this.contact, this.send).catch(() => ({ status: 0 }));
      if (status === 404 || status === 410) await this.sql('DELETE FROM push WHERE endpoint = ?', endpoint);
      need(status >= 200 && status < 300, `الإشعار ماتبعتش (${status}). فعّل الإشعارات تاني.`, 502);
      return reply({ ok: true });
    }

    // Owner only from here.
    need(me.role === 'owner', 'الصفحة دي للمالك بس', 403);
    if (is('GET', '/orders')) {
      const q = text(url.searchParams.get('q'), 40), day = url.searchParams.get('day');
      const rows = q
        ? await this.sql('SELECT * FROM orders WHERE id = ? OR phone LIKE ? OR name LIKE ? ORDER BY id DESC LIMIT 100', Number(q) || -1, `%${q.replace(/^0/, '')}%`, `%${q}%`)
        : await this.sql('SELECT * FROM orders WHERE day = ? ORDER BY id DESC', day || cairo(this.now()).day);
      return reply(rows.map((o) => this.full(o)));
    }
    const range = () => {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      need(/^\d{4}-\d\d-\d\d$/.test(from) && /^\d{4}-\d\d-\d\d$/.test(to), 'اختار المدة');
      return [from, to];
    };
    if (is('GET', '/report')) {
      const days = range();
      await this.change((app) => app.saveTaps());
      return reply(await this.report(...days));
    }
    if (is('GET', '/orders.csv')) {
      const [from, to] = range();
      return new Response(await this.csv(from, to), { headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="orders-${from}-${to}.csv"` } });
    }
    if (is('GET', '/backup.json')) {
      const out = { made: new Date(this.now()).toISOString(), ...(await this.many(...SETTINGS)) };
      out.orders = (await this.sql('SELECT * FROM orders ORDER BY id')).map((o) => this.full(o));
      return reply(out, 200, { 'content-disposition': `attachment; filename="backup-${cairo(this.now()).day}.json"` });
    }
    if (is('POST', '/items')) return reply(await this.editItem(null, this.body(r)), 201);
    m = /^\/items\/([\w-]+)$/.exec(path);
    if (m && method === 'POST') {
      need((await this.get('items')).some((i) => i.id === m[1]), 'الصنف مش موجود', 404);
      return reply(await this.editItem(m[1], this.body(r)));
    }
    if (m && method === 'DELETE') {
      const items = await this.get('items'), item = items.find((i) => i.id === m[1]);
      need(item && !item.byo, 'الصنف ده مينفعش يتمسح، ممكن تخفيه');
      await this.save('items', items.filter((i) => i !== item));
      return reply({ ok: true });
    }
    if (is('POST', '/confirm-prices')) {
      const { items, extras } = await this.many('items', 'extras');
      for (const x of [...items, ...extras]) if (x.confirm === 'old') x.confirm = null;
      await this.set('extras', extras);
      await this.save('items', items);
      return reply({ ok: true });
    }
    if (is('POST', '/extras')) {
      const { extras } = this.body(r);
      need(Array.isArray(extras) && extras.length <= 60, 'راجع الإضافات');
      const old = await this.get('extras');
      const next = extras.map((e) => {
        const before = old.find((x) => x.id === e.id);
        const name = text(e.name, 60), price = piasters(e.price);
        need(name, 'اكتب اسم الإضافة');
        return { id: before?.id || 'x-' + token().slice(0, 10), name, price, on: e.on !== false, confirm: before && before.price === price ? before.confirm : null };
      });
      await this.save('extras', next);
      return reply(next);
    }
    if (is('POST', '/byo')) {
      const b = this.body(r), byo = await this.get('byo');
      for (const k of ['fillings', 'extras']) {
        if (!(k in b)) continue;
        const names = [...new Set((Array.isArray(b[k]) ? b[k] : []).map((n) => text(n, 40)).filter(Boolean))].slice(0, 40);
        need(names.length >= (k === 'fillings' ? byo.count : 1), 'القائمة قصيرة');
        byo[k] = names.map((name) => ({ name, on: byo[k].find((x) => x.name === name)?.on ?? true }));
      }
      await this.save('byo', byo);
      return reply(byo);
    }
    if (is('POST', '/categories')) {
      const { categories } = this.body(r), old = await this.get('categories');
      need(Array.isArray(categories) && categories.length && categories.length <= 40, 'راجع الأقسام');
      const next = categories.map((c) => {
        const before = old.find((x) => x.id === c.id);
        const name = text(c.name, 40);
        need(name, 'اكتب اسم القسم');
        return { id: before?.id || 'c-' + token().slice(0, 10), name, photo: before?.photo || '' };
      });
      const used = (await this.get('items')).find((i) => !next.some((c) => c.id === i.cat));
      need(!used, `القسم فيه أصناف زي «${used?.name}». انقلها الأول.`);
      await this.save('categories', next);
      return reply(next);
    }
    if (is('POST', '/zones')) {
      const { zones } = this.body(r), old = await this.get('zones');
      need(Array.isArray(zones) && zones.length <= 40, 'راجع المناطق');
      const next = zones.map((z) => {
        const name = text(z.name, 60);
        need(name, 'اكتب اسم المنطقة');
        return { id: old.find((x) => x.id === z.id)?.id || 'z-' + token().slice(0, 10), name, fee: z.fee === null ? null : piasters(z.fee, 'راجع رسوم التوصيل'), min: piasters(z.min || 0, 'راجع أقل طلب'), on: z.on !== false };
      });
      await this.save('zones', next);
      return reply(next);
    }
    if (is('POST', '/store')) return reply(await this.editStore(this.body(r)));
    if (is('POST', '/photo')) {
      const { data } = r;
      need(data.length <= 600_000, 'الصورة كبيرة. صغّرها وجرّب تاني.', 413);
      const jpg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
      const webp = String.fromCharCode(...data.slice(0, 4), ...data.slice(8, 12)) === 'RIFFWEBP';
      need(jpg || webp, 'الملف ده مش صورة');
      const id = token();
      await this.sql('INSERT INTO photos (id, type, data, created) VALUES (?, ?, ?, ?)', id, jpg ? 'image/jpeg' : 'image/webp', data, this.now());
      // Photos replaced more than a day ago are no longer used by any item.
      const used = new Set((await this.get('items')).map((i) => i.photo.slice(4)));
      for (const p of await this.sql('SELECT id FROM photos WHERE created < ?', this.now() - DAY)) if (!used.has(p.id)) await this.sql('DELETE FROM photos WHERE id = ?', p.id);
      return reply({ photo: `img/${id}` }, 201);
    }
    if (is('POST', '/pin')) {
      const { role, pin, current } = this.body(r);
      need(['owner', 'staff'].includes(role), 'نوع مش معروف');
      const pins = await this.get('pins'), { owner } = pins;
      need(await this.guarded(ip, async () => same(owner.hash, await this.pinHash(String(current ?? ''), owner.salt))), 'رقم المالك الحالي غلط', 401);
      if (role === 'staff' && !pin) {
        delete pins.staff;
        await this.set('pins', pins);
        await this.sql("DELETE FROM sessions WHERE role = 'staff'");
        return reply({ ok: true });
      }
      await this.setPin(role, pin);
      return role === 'owner' ? this.newSession('owner', url) : reply({ ok: true });
    }
    // Turning the proposal into the real site: needs the developer's code and confirmed prices.
    if (is('POST', '/publish')) {
      const { code, published } = this.body(r);
      need(await this.guarded(ip, () => this.codeOk(code)), 'كود التفعيل غلط', 401);
      if (published) {
        const { items, extras } = await this.many('items', 'extras');
        const left = [...items.filter((i) => !i.hidden), ...extras].filter((x) => x.confirm).length;
        need(!left, `لسه ${left} سعر محتاج تأكيد قبل النشر`);
      }
      const store = await this.get('store');
      store.published = !!published;
      await this.save('store', store);
      return reply(store);
    }
    throw new Fail(404, 'مش موجود');
  }

  async codeOk(code) {
    return !!this.setupCode && same(await sha(String(code ?? '').trim()), await sha(this.setupCode));
  }
}
