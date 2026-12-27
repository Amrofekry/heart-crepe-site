// The whole back end: menu, orders, login, reports, photos.
// It only needs a synchronous SQL function, so it runs on a Cloudflare
// Durable Object (worker.js) and on plain Node (dev.js) without changes.
import seed from '../assets/seed.js';
import { cairo, clock, isOpen, mobile, priceLine } from '../assets/shared.js';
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
  // sql(query, ...params) -> array of rows; tx(fn) runs fn atomically.
  constructor({ sql, tx, setupCode = '', now = Date.now, waitUntil = () => {}, fetch: send = (...a) => fetch(...a) }) {
    Object.assign(this, { sql, tx, setupCode, now, waitUntil, send });
    this.hits = new Map();
    this.migrate();
  }

  migrate() {
    for (const q of [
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
    ]) this.sql(q);
    for (const k of Object.keys(seed)) if (this.get(k) === undefined) this.set(k, seed[k]);
  }

  get(k) {
    const row = this.sql('SELECT v FROM kv WHERE k = ?', k)[0];
    return row && JSON.parse(row.v);
  }
  set(k, v) { this.sql('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v)); }
  next() { const n = (this.get('seq') || 0) + 1; this.set('seq', n); return n; }
  // Saves a piece of the menu or settings and moves the revision, so open pages refresh.
  save(k, v) { this.set(k, v); this.set('rev', (this.get('rev') || 0) + 1); }
  menu() { return { items: this.get('items'), extras: this.get('extras'), byo: this.get('byo') }; }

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
  publicState() {
    const store = this.get('store');
    const { published } = store;
    return {
      rev: this.get('rev') || 0,
      now: this.now(),
      store,
      open: isOpen(store.hours, this.now()),
      zones: this.get('zones').filter((z) => z.on),
      categories: this.get('categories'),
      items: this.get('items').filter((i) => !i.hidden).map(({ hidden, confirm, ...i }) => (!published && confirm === 'unclear' ? { ...i, unsure: true } : i)),
      extras: this.get('extras').filter((e) => e.on).map(({ confirm, ...e }) => e),
      byo: this.get('byo'),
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
  readOrder(b, staff) {
    const store = this.get('store');
    const menu = this.menu();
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
      const z = this.get('zones').find((x) => x.id === b.zone && x.on);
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

  insert(o, source, key) {
    const now = this.now();
    const status = 'new';
    const id = this.tx(() => {
      this.sql(
        `INSERT INTO orders (token, key, seq, created, day, updated, status, source, mode, zone, name, phone, address, note, items, subtotal, fee, log)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        token(), key, this.next(), now, cairo(now).day, now, status, source, o.mode, o.zone, o.name, o.phone, o.address, o.note,
        JSON.stringify(o.items), o.subtotal, o.fee, JSON.stringify([[status, now]]),
      );
      return this.sql('SELECT id FROM orders WHERE key = ?', key)[0].id;
    });
    return this.sql('SELECT * FROM orders WHERE id = ?', id)[0];
  }

  placeOrder(b, ip) {
    const key = text(b.key, 60);
    need(/^[\w-]{16,60}$/.test(key), 'حدّث الصفحة وجرّب تاني');
    // The same tap sent twice on a weak connection returns the first order.
    const again = this.sql('SELECT * FROM orders WHERE key = ?', key)[0];
    if (again) return this.track(again);

    const store = this.get('store');
    if (store.paused) throw new Fail(423, store.pauseNote || 'وقفنا استقبال الطلبات شوية بسبب الضغط. جرّب بعد شوية أو كلمنا.');
    if (!isOpen(store.hours, this.now())) throw new Fail(423, 'المحل قافل دلوقتي');
    this.limit(`order:${ip}`, 20, 10 * MIN, 'طلبات كتير في وقت قصير. استنى شوية أو كلمنا تليفون.');
    const o = this.readOrder(b, false);
    if (Number.isInteger(b.subtotal) && b.subtotal !== o.subtotal) throw new Fail(409, 'في سعر اتغير وانت بتطلب. راجع السلة وأكد تاني.', { refresh: true });
    const waiting = this.sql("SELECT COUNT(*) AS n FROM orders WHERE phone = ? AND status = 'new'", o.phone)[0].n;
    if (waiting >= 3) throw new Fail(429, 'عندك 3 طلبات لسه مستنية التأكيد. كلمنا تليفون لو مستعجل.');

    const saved = this.insert(o, 'web', key);
    this.waitUntil(this.notify());
    return this.track(saved);
  }

  move(id, action, b, by) {
    const o = this.sql('SELECT * FROM orders WHERE id = ?', id)[0];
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
    this.sql('UPDATE orders SET status = ?, fee = ?, eta = ?, reason = ?, log = ?, updated = ?, seq = ? WHERE id = ?',
      to, fee, eta, reason, JSON.stringify(log), this.now(), this.next(), id);
    return this.full(this.sql('SELECT * FROM orders WHERE id = ?', id)[0]);
  }

  async notify() {
    const subs = this.sql('SELECT endpoint FROM push');
    if (!subs.length) return;
    const keys = await this.vapid();
    await Promise.all(subs.map(async ({ endpoint }) => {
      try {
        const res = await sendPush(endpoint, keys, this.now(), this.send);
        if (res.status === 404 || res.status === 410) this.sql('DELETE FROM push WHERE endpoint = ?', endpoint);
      } catch { /* the page itself still rings; a failed push must never fail an order */ }
    }));
  }
  async vapid() {
    let keys = this.get('vapid');
    if (!keys) { keys = await pushKeys(); this.set('vapid', keys); }
    return keys;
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
    const pins = this.get('pins') || {};
    for (const [other, p] of Object.entries(pins)) {
      if (other !== role && same(p.hash, await this.pinHash(pin, p.salt))) throw new Fail(400, 'لازم رقم المالك يكون غير رقم الكاشير');
    }
    const salt = token();
    pins[role] = { salt, hash: await this.pinHash(pin, salt) };
    this.set('pins', pins);
    this.sql('DELETE FROM sessions WHERE role = ?', role);
  }
  // Wrong guesses are stored, so restarting the server does not reset the lock.
  async guarded(ip, check) {
    const now = this.now();
    const fails = (this.get('fails') || []).filter((f) => f[0] > now - 60 * MIN);
    need(fails.filter((f) => f[1] === ip && f[0] > now - 10 * MIN).length < 5 && fails.length < 30, 'محاولات غلط كتير. استنى 10 دقايق وجرّب تاني.', 429);
    const result = await check();
    if (!result) { this.set('fails', [...fails, [now, ip]]); return null; }
    if (fails.length) this.set('fails', fails.filter((f) => f[1] !== ip));
    return result;
  }
  async newSession(role, url) {
    const t = token();
    this.sql('INSERT INTO sessions (id, role, created) VALUES (?, ?, ?)', await sha(t), role, this.now());
    return reply({ role }, 200, { 'set-cookie': this.cookie(t, SESSION_DAYS * 86400, url) });
  }
  cookie(value, age, url) {
    return `hc=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}`;
  }
  async who(req) {
    const t = /(?:^|;\s*)hc=([\w-]+)/.exec(req.headers.get('cookie') || '')?.[1];
    if (!t) return null;
    return this.sql('SELECT id, role FROM sessions WHERE id = ? AND created > ?', await sha(t), this.now() - SESSION_DAYS * DAY)[0] || null;
  }

  // Old orders keep their numbers for reports and lose the customer's details.
  forgetOldCustomers() {
    const today = cairo(this.now()).day;
    if (this.get('purged') === today) return;
    const before = this.now() - this.get('store').keepDays * DAY;
    this.sql("UPDATE orders SET name = '', phone = '', address = '', note = '' WHERE created < ? AND (name <> '' OR phone <> '' OR address <> '' OR note <> '')", before);
    this.sql('DELETE FROM sessions WHERE created < ?', this.now() - SESSION_DAYS * DAY);
    this.set('purged', today);
  }

  report(from, to) {
    const rows = this.sql("SELECT created, status, source, mode, items, subtotal, fee, reason, phone FROM orders WHERE day >= ? AND day <= ? AND source <> 'test'", from, to);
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
    for (const t of this.sql('SELECT kind, SUM(n) AS n FROM taps WHERE day >= ? AND day <= ? GROUP BY kind', from, to)) r.taps[t.kind] = t.n;
    return r;
  }

  csv(from, to) {
    const rows = this.sql("SELECT * FROM orders WHERE day >= ? AND day <= ? AND source <> 'test' ORDER BY id", from, to);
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
  editItem(id, b) {
    const items = this.get('items');
    let item = items.find((i) => i.id === id);
    const fresh = !item;
    if (fresh) item = { id: 'i-' + token().slice(0, 10), cat: '', name: '', desc: '', price: null, on: true, hidden: false, spice: false, extras: false, photo: '', confirm: null };
    if ('name' in b) item.name = text(b.name, 80);
    if ('desc' in b) item.desc = text(b.desc, 240);
    if ('cat' in b) { need(this.get('categories').some((c) => c.id === b.cat), 'اختار القسم'); item.cat = b.cat; }
    if ('price' in b) { item.price = b.price === null ? null : piasters(b.price); item.confirm = item.price === null ? 'unclear' : null; }
    if ('photo' in b) { need(b.photo === '' || /^img\/[\w-]+$/.test(b.photo), 'الصورة مش مظبوطة'); item.photo = b.photo; }
    for (const k of ['on', 'hidden', 'spice', 'extras']) if (k in b) item[k] = !!b[k];
    need(item.name && item.cat, 'اكتب اسم الصنف واختار القسم');
    if (fresh) items.push(item);
    this.save('items', items);
    return item;
  }

  editStore(b) {
    const s = this.get('store');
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
    this.save('store', s);
    return s;
  }

  // ---------- routes ----------
  async handle(req) {
    try {
      return await this.route(req);
    } catch (e) {
      if (e instanceof Fail) return reply({ error: e.message, ...e.extra }, e.status);
      console.error(e);
      return reply({ error: 'حصلت مشكلة عندنا. جرّب تاني بعد شوية.' }, 500);
    }
  }

  async body(req) {
    const raw = await req.text();
    need(raw.length <= 30_000, 'الطلب كبير جدًا', 413);
    try { const b = JSON.parse(raw || '{}'); need(b && typeof b === 'object' && !Array.isArray(b), 'بيانات مش مفهومة'); return b; } catch (e) { throw e instanceof Fail ? e : new Fail(400, 'بيانات مش مفهومة'); }
  }

  async route(req) {
    const url = new URL(req.url);
    const { method } = req;
    const path = url.pathname;
    const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || 'local';
    const is = (m, p) => method === m && path === p;

    if (method === 'GET' && path.startsWith('/img/')) {
      const photo = this.sql('SELECT type, data FROM photos WHERE id = ?', path.slice(5))[0];
      return photo ? new Response(photo.data, { headers: { 'content-type': photo.type, 'cache-control': 'public, max-age=31536000, immutable' } }) : new Response('', { status: 404 });
    }
    // A form on another website cannot send this header, so it cannot act as the owner.
    if (method !== 'GET') need(req.headers.get('x-hc') === '1', 'طلب مرفوض', 403);

    if (is('GET', '/api/public')) return reply(this.publicState());
    if (is('POST', '/api/orders')) return reply(this.placeOrder(await this.body(req), ip), 201);
    if (is('POST', '/api/tap')) {
      const { kind } = await this.body(req);
      need(['call', 'whatsapp', 'directions', 'visit'].includes(kind), 'نوع مش معروف');
      this.limit(`tap:${ip}`, 30, MIN, 'كتير');
      this.sql('INSERT INTO taps (day, kind, n) VALUES (?, ?, 1) ON CONFLICT (day, kind) DO UPDATE SET n = n + 1', cairo(this.now()).day, kind);
      return reply({ ok: true });
    }
    let m = /^\/api\/orders\/([\w-]{20,40})(\/cancel)?$/.exec(path);
    if (m) {
      const o = this.sql('SELECT * FROM orders WHERE token = ?', m[1])[0];
      need(o, 'الطلب مش موجود', 404);
      if (method === 'GET' && !m[2]) return reply(this.track(o));
      if (method === 'POST' && m[2]) {
        need(o.status === 'new', 'المطعم بدأ في طلبك. كلمنا تليفون لو عايز تلغيه.', 409);
        this.move(o.id, 'cancel', { reason: 'العميل لغى الطلب' }, 'customer');
        return reply(this.track(this.sql('SELECT * FROM orders WHERE id = ?', o.id)[0]));
      }
    }
    if (path.startsWith('/api/admin/')) return this.admin(req, url, method, path.slice(10), ip);
    throw new Fail(404, 'مش موجود');
  }

  async admin(req, url, method, path, ip) {
    const is = (m, p) => method === m && path === p;
    if (is('POST', '/login')) {
      const { pin } = await this.body(req);
      const pins = this.get('pins') || {};
      need(pins.owner, 'لازم تفعّل اللوحة الأول بكود التفعيل', 409);
      const role = await this.guarded(ip, async () => {
        for (const r of ['owner', 'staff']) if (pins[r] && same(pins[r].hash, await this.pinHash(String(pin ?? ''), pins[r].salt))) return r;
        return null;
      });
      need(role, 'الرقم السري غلط', 401);
      return this.newSession(role, url);
    }
    // First start, or a forgotten PIN: needs the activation code kept by the developer.
    if (is('POST', '/setup')) {
      const { code, pin } = await this.body(req);
      this.checkPin(pin);
      need(await this.guarded(ip, () => this.codeOk(code)), 'كود التفعيل غلط', 401);
      await this.setPin('owner', pin);
      return this.newSession('owner', url);
    }
    const me = await this.who(req);
    if (is('GET', '/me')) return reply({ role: me?.role || null, ready: !!this.get('pins')?.owner });
    need(me, 'سجل دخولك تاني', 401);
    if (is('POST', '/logout')) {
      this.sql('DELETE FROM sessions WHERE id = ?', me.id);
      return reply({ ok: true }, 200, { 'set-cookie': this.cookie('', 0, url) });
    }

    // Both the owner and the cashier.
    if (is('GET', '/sync')) {
      this.forgetOldCustomers();
      const since = Number(url.searchParams.get('since')) || 0;
      const rows = since
        ? this.sql('SELECT * FROM orders WHERE seq > ? ORDER BY seq', since)
        : this.sql(`SELECT * FROM orders WHERE status IN ${ACTIVE} OR day = ? ORDER BY id`, cairo(this.now()).day);
      const orders = rows.map((o) => {
        const f = this.full(o);
        f.visits = o.phone ? this.sql("SELECT COUNT(*) AS n FROM orders WHERE phone = ? AND status = 'done' AND id < ?", o.phone, o.id)[0].n : 0;
        return f;
      });
      return reply({ now: this.now(), seq: this.get('seq') || 0, rev: this.get('rev') || 0, orders });
    }
    if (is('GET', '/config')) {
      const c = { rev: this.get('rev') || 0, role: me.role };
      for (const k of ['store', 'zones', 'categories', 'items', 'extras', 'byo']) c[k] = this.get(k);
      c.staffPin = !!this.get('pins')?.staff;
      return reply(c);
    }
    if (is('POST', '/orders')) {
      const b = await this.body(req);
      const o = this.readOrder(b, true);
      return reply(this.full(this.insert(o, 'phone', token())), 201);
    }
    if (is('POST', '/orders/test')) {
      const item = this.get('items').find((i) => i.on && !i.hidden && !i.byo && i.price);
      need(item, 'مفيش أصناف متاحة');
      const o = { items: [{ id: item.id, qty: 1, unit: item.price, name: item.name, detail: item.spice ? 'حار' : '', note: '' }], subtotal: item.price, mode: 'pickup', zone: '', fee: 0, name: 'طلب تجريبي', phone: '', address: '', note: 'ده طلب للتجربة ومش بيتحسب في التقارير' };
      const saved = this.insert(o, 'test', token());
      this.waitUntil(this.notify());
      return reply(this.full(saved), 201);
    }
    let m = /^\/orders\/(\d+)\/(accept|ready|out|done|cancel|undo)$/.exec(path);
    if (m && method === 'POST') return reply(this.move(+m[1], m[2], await this.body(req), me.role));
    m = /^\/(items|extras)\/([\w-]+)\/on$/.exec(path);
    if (m && method === 'POST') {
      const { on } = await this.body(req);
      const list = this.get(m[1]);
      const entry = list.find((x) => x.id === m[2]);
      need(entry, 'مش موجود', 404);
      entry.on = !!on;
      this.save(m[1], list);
      return reply(entry);
    }
    if (is('POST', '/byo/on')) {
      const { list, name, on } = await this.body(req);
      const byo = this.get('byo');
      const entry = ['fillings', 'extras'].includes(list) && byo[list].find((x) => x.name === name);
      need(entry, 'مش موجود', 404);
      entry.on = !!on;
      this.save('byo', byo);
      return reply(byo);
    }
    if (is('POST', '/pause')) {
      const { paused, note } = await this.body(req);
      return reply(this.editStore({ paused, pauseNote: note ?? '' }));
    }
    if (is('GET', '/push')) return reply({ key: (await this.vapid()).pub });
    if (is('POST', '/push')) {
      const { endpoint } = await this.body(req);
      need(pushHostAllowed(endpoint), 'الجهاز ده مش مدعوم');
      this.sql('INSERT INTO push (endpoint, created) VALUES (?, ?) ON CONFLICT (endpoint) DO NOTHING', endpoint, this.now());
      this.sql('DELETE FROM push WHERE endpoint NOT IN (SELECT endpoint FROM push ORDER BY created DESC LIMIT 10)');
      return reply({ ok: true });
    }

    // Owner only from here.
    need(me.role === 'owner', 'الصفحة دي للمالك بس', 403);
    if (is('GET', '/orders')) {
      const q = text(url.searchParams.get('q'), 40), day = url.searchParams.get('day');
      const rows = q
        ? this.sql('SELECT * FROM orders WHERE id = ? OR phone LIKE ? OR name LIKE ? ORDER BY id DESC LIMIT 100', Number(q) || -1, `%${q.replace(/^0/, '')}%`, `%${q}%`)
        : this.sql('SELECT * FROM orders WHERE day = ? ORDER BY id DESC', day || cairo(this.now()).day);
      return reply(rows.map((o) => this.full(o)));
    }
    const range = () => {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      need(/^\d{4}-\d\d-\d\d$/.test(from) && /^\d{4}-\d\d-\d\d$/.test(to), 'اختار المدة');
      return [from, to];
    };
    if (is('GET', '/report')) return reply(this.report(...range()));
    if (is('GET', '/orders.csv')) {
      const [from, to] = range();
      return new Response(this.csv(from, to), { headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="orders-${from}-${to}.csv"` } });
    }
    if (is('GET', '/backup.json')) {
      const out = { made: new Date(this.now()).toISOString() };
      for (const k of ['store', 'zones', 'categories', 'items', 'extras', 'byo']) out[k] = this.get(k);
      out.orders = this.sql('SELECT * FROM orders ORDER BY id').map((o) => this.full(o));
      return reply(out, 200, { 'content-disposition': `attachment; filename="backup-${cairo(this.now()).day}.json"` });
    }
    if (is('POST', '/items')) return reply(this.editItem(null, await this.body(req)), 201);
    m = /^\/items\/([\w-]+)$/.exec(path);
    if (m && method === 'POST') {
      need(this.get('items').some((i) => i.id === m[1]), 'الصنف مش موجود', 404);
      return reply(this.editItem(m[1], await this.body(req)));
    }
    if (m && method === 'DELETE') {
      const items = this.get('items'), item = items.find((i) => i.id === m[1]);
      need(item && !item.byo, 'الصنف ده مينفعش يتمسح، ممكن تخفيه');
      this.save('items', items.filter((i) => i !== item));
      return reply({ ok: true });
    }
    if (is('POST', '/confirm-prices')) {
      const items = this.get('items'), extras = this.get('extras');
      for (const x of [...items, ...extras]) if (x.confirm === 'old') x.confirm = null;
      this.set('extras', extras);
      this.save('items', items);
      return reply({ ok: true });
    }
    if (is('POST', '/extras')) {
      const { extras } = await this.body(req);
      need(Array.isArray(extras) && extras.length <= 60, 'راجع الإضافات');
      const old = this.get('extras');
      this.save('extras', extras.map((e) => {
        const before = old.find((x) => x.id === e.id);
        const name = text(e.name, 60), price = piasters(e.price);
        need(name, 'اكتب اسم الإضافة');
        return { id: before?.id || 'x-' + token().slice(0, 10), name, price, on: e.on !== false, confirm: before && before.price === price ? before.confirm : null };
      }));
      return reply(this.get('extras'));
    }
    if (is('POST', '/byo')) {
      const b = await this.body(req), byo = this.get('byo');
      for (const k of ['fillings', 'extras']) {
        if (!(k in b)) continue;
        const names = [...new Set((Array.isArray(b[k]) ? b[k] : []).map((n) => text(n, 40)).filter(Boolean))].slice(0, 40);
        need(names.length >= (k === 'fillings' ? byo.count : 1), 'القائمة قصيرة');
        byo[k] = names.map((name) => ({ name, on: byo[k].find((x) => x.name === name)?.on ?? true }));
      }
      this.save('byo', byo);
      return reply(byo);
    }
    if (is('POST', '/categories')) {
      const { categories } = await this.body(req), old = this.get('categories');
      need(Array.isArray(categories) && categories.length && categories.length <= 40, 'راجع الأقسام');
      const next = categories.map((c) => {
        const before = old.find((x) => x.id === c.id);
        const name = text(c.name, 40);
        need(name, 'اكتب اسم القسم');
        return { id: before?.id || 'c-' + token().slice(0, 10), name, photo: before?.photo || '' };
      });
      const used = this.get('items').find((i) => !next.some((c) => c.id === i.cat));
      need(!used, `القسم فيه أصناف زي «${used?.name}». انقلها الأول.`);
      this.save('categories', next);
      return reply(next);
    }
    if (is('POST', '/zones')) {
      const { zones } = await this.body(req), old = this.get('zones');
      need(Array.isArray(zones) && zones.length <= 40, 'راجع المناطق');
      this.save('zones', zones.map((z) => {
        const name = text(z.name, 60);
        need(name, 'اكتب اسم المنطقة');
        return { id: old.find((x) => x.id === z.id)?.id || 'z-' + token().slice(0, 10), name, fee: z.fee === null ? null : piasters(z.fee, 'راجع رسوم التوصيل'), min: piasters(z.min || 0, 'راجع أقل طلب'), on: z.on !== false };
      }));
      return reply(this.get('zones'));
    }
    if (is('POST', '/store')) return reply(this.editStore(await this.body(req)));
    if (is('POST', '/photo')) {
      const data = new Uint8Array(await req.arrayBuffer());
      need(data.length <= 600_000, 'الصورة كبيرة. صغّرها وجرّب تاني.', 413);
      const jpg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
      const webp = String.fromCharCode(...data.slice(0, 4), ...data.slice(8, 12)) === 'RIFFWEBP';
      need(jpg || webp, 'الملف ده مش صورة');
      const id = token();
      this.sql('INSERT INTO photos (id, type, data, created) VALUES (?, ?, ?, ?)', id, jpg ? 'image/jpeg' : 'image/webp', data, this.now());
      // Photos replaced more than a day ago are no longer used by any item.
      const used = new Set(this.get('items').map((i) => i.photo.slice(4)));
      for (const p of this.sql('SELECT id FROM photos WHERE created < ?', this.now() - DAY)) if (!used.has(p.id)) this.sql('DELETE FROM photos WHERE id = ?', p.id);
      return reply({ photo: `img/${id}` }, 201);
    }
    if (is('POST', '/pin')) {
      const { role, pin, current } = await this.body(req);
      need(['owner', 'staff'].includes(role), 'نوع مش معروف');
      const owner = this.get('pins').owner;
      need(await this.guarded(ip, async () => same(owner.hash, await this.pinHash(String(current ?? ''), owner.salt))), 'رقم المالك الحالي غلط', 401);
      if (role === 'staff' && !pin) {
        const pins = this.get('pins');
        delete pins.staff;
        this.set('pins', pins);
        this.sql("DELETE FROM sessions WHERE role = 'staff'");
        return reply({ ok: true });
      }
      await this.setPin(role, pin);
      return role === 'owner' ? this.newSession('owner', url) : reply({ ok: true });
    }
    // Turning the proposal into the real site: needs the developer's code and confirmed prices.
    if (is('POST', '/publish')) {
      const { code, published } = await this.body(req);
      need(await this.guarded(ip, () => this.codeOk(code)), 'كود التفعيل غلط', 401);
      if (published) {
        const left = [...this.get('items').filter((i) => !i.hidden), ...this.get('extras')].filter((x) => x.confirm).length;
        need(!left, `لسه ${left} سعر محتاج تأكيد قبل النشر`);
      }
      const store = this.get('store');
      store.published = !!published;
      this.save('store', store);
      return reply(store);
    }
    throw new Fail(404, 'مش موجود');
  }

  async codeOk(code) {
    return !!this.setupCode && same(await sha(String(code ?? '').trim()), await sha(this.setupCode));
  }
}
