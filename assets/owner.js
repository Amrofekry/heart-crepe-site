// Owner page: live orders, menu, reports and settings.
import { cairo, clock, dateTime, html, isOpen, latinDigits, localPhone, mobile, money, priceLine, statusNames, waLink } from './shared.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const app = $('#app'), sheet = $('#sheet');
const site = new URL('../', location.href).href;

let C = null;                // menu and settings
let role = null;
let tab = 'orders';
let orders = new Map();
let seq = 0, skew = 0, misses = 0;
let filter = 'all', query = '';
let span = 'today';
let phoneOrder = null;       // the order being typed for a caller
let installer = null;

const now = () => Date.now() + skew;
const total = (o) => o.subtotal + (o.fee || 0);
// "٩٠", "90 ج" and "1,200" are read as numbers. Anything without a digit is null.
const pounds = (v) => { const d = latinDigits(v).replace('٫', '.').replace(/[^\d.]/g, ''); const n = Number(d); return !/\d/.test(d) || Number.isNaN(n) ? null : Math.round(n * 100); };
const show = (p) => (p == null ? '' : p / 100);

async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const raw = body instanceof Blob;
  const res = await fetch('../api/admin/' + path, {
    method, credentials: 'same-origin',
    headers: method === 'GET' ? {} : { 'x-hc': '1', ...(raw ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  if (!(res.headers.get('content-type') || '').includes('json')) throw Object.assign(new Error('السيرفر مش متاح. راجع النت وجرّب تاني.'), { network: true });
  const data = await res.json();
  if (res.status === 401 && C) { C = null; start(); }
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2800);
}
async function attempt(job, done) {
  try { const r = await job(); if (done) toast(done); return r ?? true; } catch (e) { toast(e.network === undefined && !e.status ? 'النت مقطوع. جرّب تاني.' : e.message); return null; }
}

// ---------- login ----------
function login(ready, message = '') {
  sheet.close();
  app.innerHTML = html`<div class="login"><form id="${ready ? 'login' : 'setup'}">
    <img src="../assets/icons/icon.svg" alt="">
    <h1>${ready ? 'لوحة المطعم' : 'تفعيل اللوحة'}</h1>
    ${ready ? '' : html`<label>كود التفعيل<input name="code" autocomplete="off" dir="ltr" required></label>`}
    <label>${ready ? 'الرقم السري' : 'اختار رقم سري جديد، 6 خانات أو أكتر'}<input name="pin" type="password" inputmode="numeric" autocomplete="${ready ? 'current-password' : 'new-password'}" dir="ltr" required></label>
    <p class="err" role="alert">${message}</p>
    <button class="btn main">${ready ? 'ادخل' : 'فعّل وادخل'}</button>
    <button type="button" class="link" data-act="${ready ? 'forgot' : 'back-login'}">${ready ? 'نسيت الرقم السري' : 'عندي رقم سري'}</button>
  </form></div>`;
}

// ---------- frame ----------
function frame() {
  const tabs = [['orders', 'الطلبات'], ['menu', 'المنيو'], ...(role === 'owner' ? [['reports', 'التقارير'], ['settings', 'الإعدادات']] : [])];
  app.innerHTML = html`<header class="top"><div class="wrap"><b>${C.store.name}</b><button class="state" id="state" data-act="pause"></button></div></header>
    <div id="strips" role="status"></div>
    <nav class="nav" aria-label="الأقسام">${tabs.map(([id, name]) => html`<button data-act="tab" data-tab="${id}" aria-current="${tab === id}">${name}<i class="num" data-count="${id}" hidden></i></button>`)}</nav>
    <main class="wrap" id="main"></main>`;
  paint();
}
function paint() {
  paintTop();
  ({ orders: paintOrders, menu: paintMenu, reports: paintReports, settings: paintSettings })[tab]();
}
const waiting = () => [...orders.values()].filter((o) => o.status === 'new');
const unsure = () => [...C.items.filter((i) => !i.hidden), ...C.extras].filter((x) => x.confirm);

function paintTop() {
  const state = $('#state');
  if (!C || !state) return;
  const s = C.store;
  const open = isOpen(s.hours, now());
  state.className = 'state' + (s.paused || !open ? ' off' : '');
  state.textContent = s.paused ? 'الطلبات متوقفة' : open ? 'بنستقبل طلبات' : 'خارج المواعيد';
  const n = waiting().length;
  const count = (id, v) => { const e = $(`[data-count=${id}]`); if (e) { e.hidden = !v; e.textContent = v; } };
  count('orders', n);
  count('menu', role === 'owner' ? unsure().length : 0);
  document.title = n ? `(${n}) طلب جديد` : `لوحة ${s.name}`;
  const strips = html`
    ${misses > 1 && html`<div class="strip bad">مفيش اتصال. الطلبات الجديدة مش هتظهر لحد ما النت يرجع.</div>`}
    ${sound?.state !== 'running' && html`<button class="strip warn" data-act="sound">دوس هنا عشان صوت الطلبات يشتغل</button>`}
    ${alerts.known && !alerts.on && !localStorage.getItem('hc-no-alerts') && html`<button class="strip bad" data-act="alerts">الإشعارات مش شغالة على الجهاز ده. دوس هنا</button>`}
    ${n > 0 && html`<button class="strip ring" data-act="tab" data-tab="orders">${n === 1 ? 'طلب جديد مستني تأكيدك' : `${n} طلبات مستنية تأكيدك`}</button>`}`.toString();
  if (paintTop.last !== strips || !$('#strips').innerHTML) { $('#strips').innerHTML = strips; paintTop.last = strips; }
}

// ---------- orders ----------
const ago = (t) => { const m = Math.max(0, Math.round((now() - t) / 60000)); return m < 1 ? 'دلوقتي' : m < 60 ? `من ${m} د` : `من ${Math.floor(m / 60)} س ${m % 60 ? `و${m % 60} د` : ''}`; };
const sources = { phone: 'تليفون', test: 'تجريبي' };

const notice = (o) => {
  const hi = `مساء الخير يا ${o.name}، معاك ${C.store.name}.`;
  const sum = `الإجمالي ${money(total(o))}${o.mode === 'delivery' ? ` شامل التوصيل ${money(o.fee || 0)}` : ''}`;
  return {
    new: `${hi} بخصوص طلبك رقم ${o.id}.`,
    preparing: `${hi} طلبك رقم ${o.id} اتأكد وبيتحضر. ${sum}. ${o.eta ? `متوقع يجهز ${clock(o.eta)}.` : ''}`,
    ready: `${hi} طلبك رقم ${o.id} جاهز، مستنيينك في الفرع. ${sum}.`,
    out: `${hi} طلبك رقم ${o.id} خرج مع المندوب. ${sum}.`,
    cancelled: `${hi} للأسف مش هنقدر نجهز طلبك رقم ${o.id}. السبب: ${o.reason}.`,
  }[o.status] || hi;
};

function card(o) {
  const next = { preparing: o.mode === 'pickup' ? ['ready', 'جاهز للاستلام'] : ['out', 'خرج مع المندوب'], ready: ['done', 'العميل استلم'], out: ['done', 'اتسلم والحساب وصل'] }[o.status];
  const late = o.eta && now() > o.eta && o.status === 'preparing';
  const active = !['done', 'cancelled'].includes(o.status);
  return html`<article class="card ${o.status === 'new' ? 'new' : ''} ${late ? 'late' : ''}">
    <div class="h"><b>طلب ${o.id}</b><span class="soft num">${active ? ago(o.created) : dateTime(o.created)}</span></div>
    <div><span class="who">${o.name || 'بيانات العميل اتمسحت'}</span> ${o.source !== 'web' && html`<span class="badge t">${sources[o.source]}</span>`} ${o.visits > 0 && html`<span class="badge">زبون قديم، ${o.visits} طلب قبل كده</span>`}
      <div>${o.mode === 'pickup' ? 'استلام من الفرع' : html`توصيل: ${o.zone}${o.address && html`، ${o.address}`}`}</div>
      ${o.status === 'preparing' && o.eta && html`<div class="${late ? 'err' : 'soft'}">${late ? 'اتأخر، كان المفروض يجهز' : 'يجهز'} ${clock(o.eta)}</div>`}
      ${o.status === 'cancelled' && html`<div class="err">اتلغى: ${o.reason}</div>`}</div>
    ${o.note && html`<div class="n">${o.note}</div>`}
    <ul>${o.items.map((i) => html`<li><span class="q num">${i.qty} ×</span><span>${i.name}</span>${i.detail && html`<small>${i.detail}</small>`}${i.note && html`<small class="n">${i.note}</small>`}</li>`)}</ul>
    <div class="sum"><span>${o.fee == null ? 'الإجمالي قبل التوصيل' : o.mode === 'delivery' ? `الإجمالي، منه ${money(o.fee)} توصيل` : 'الإجمالي'}</span><span class="num">${money(total(o))}</span></div>
    <div class="acts">
      ${o.status === 'new' && html`<button class="btn ok big" data-act="accept" data-id="${o.id}">أكّد الطلب</button>`}
      ${next && html`<button class="btn main big" data-act="move" data-id="${o.id}" data-step="${next[0]}">${next[1]}</button>`}
      ${o.phone && html`<a class="btn" href="tel:${o.phone}">اتصل</a><a class="btn" target="_blank" rel="noopener" href="${waLink(o.phone, notice(o))}">بلّغه واتساب</a>`}
      <button class="btn" data-act="print" data-id="${o.id}" data-kind="kitchen">للمطبخ</button>
      <button class="btn" data-act="print" data-id="${o.id}" data-kind="bill">إيصال</button>
      ${active && html`<button class="btn bad" data-act="cancel" data-id="${o.id}">إلغاء</button>`}
      ${o.status !== 'new' && now() - o.updated < 30 * 60000 && html`<button class="btn" data-act="move" data-id="${o.id}" data-step="undo">رجوع خطوة</button>`}
    </div></article>`;
}

function paintOrders() {
  const all = [...orders.values()];
  const today = cairo(now()).day;
  const lanes = [
    ['جديد', all.filter((o) => o.status === 'new'), 'مفيش طلبات جديدة. أول ما يوصل طلب هيظهر هنا ويرن.'],
    ['بيتحضر', all.filter((o) => o.status === 'preparing'), 'مفيش حاجة في المطبخ دلوقتي.'],
    ['جاهز وفي الطريق', all.filter((o) => ['ready', 'out'].includes(o.status)), 'مفيش طلبات خارجة.'],
  ];
  const past = all.filter((o) => ['done', 'cancelled'].includes(o.status) && o.day === today).reverse();
  $('#main').innerHTML = html`<div class="bar"><h1>الطلبات</h1><div class="acts"><button class="btn" data-act="test">جرّب طلب</button><button class="btn main" data-act="phone">طلب بالتليفون</button></div></div>
    <div class="board">${lanes.map(([name, list, empty]) => html`<section class="lane"><h2>${name}${list.length > 0 && ` (${list.length})`}</h2><div class="list">${list.length ? list.map(card) : html`<p class="empty">${empty}</p>`}</div></section>`)}</div>
    ${past.length > 0 && html`<details class="set" id="past" style="margin-top:22px" ${paintOrders.past ? html`open` : ''}><summary>خلصوا النهارده (${past.length})</summary><div class="board">${past.map(card)}</div></details>`}`;
  const d = $('#past');
  if (d) d.ontoggle = () => { paintOrders.past = d.open; };
}

function acceptSheet(o) {
  const zone = C.zones.find((z) => z.name === o.zone);
  openSheet(`أكّد طلب ${o.id}`, html`<form class="in" id="accept" data-id="${o.id}">
    <fieldset style="border:0"><legend style="font-weight:600;margin-bottom:8px">هيجهز بعد كام دقيقة؟</legend><div class="chips">${[15, 20, 30, 45, 60, 90].map((m) => html`<label class="chip"><input type="radio" name="minutes" value="${m}" ${m === 30 ? html`checked` : ''}><span class="num">${m}</span></label>`)}</div></fieldset>
    ${o.mode === 'delivery' && html`<label class="f">رسوم التوصيل لـ ${o.zone}، بالجنيه<input name="fee" inputmode="decimal" dir="ltr" value="${show(o.fee ?? zone?.fee)}" required></label>`}
    <p class="err" role="alert"></p></form>`, html`<button class="btn ok full" form="accept">أكّد وابدأ التحضير</button>`);
}
function cancelSheet(o) {
  const reasons = ['صنف من الطلب خلص', 'ضغط كبير في المطبخ', 'العنوان بره منطقة التوصيل', 'مش قادرين نوصل للعميل', 'العميل طلب الإلغاء', 'طلب مش جد'];
  openSheet(`إلغاء طلب ${o.id}`, html`<form class="in" id="cancel" data-id="${o.id}"><p class="soft">السبب هيظهر للعميل في صفحة المتابعة.</p><div class="chips">${reasons.map((r, n) => html`<label class="chip"><input type="radio" name="reason" value="${r}" ${n ? '' : html`checked`}><span>${r}</span></label>`)}</div></form>`, html`<button class="btn main full" form="cancel">إلغاء الطلب</button>`);
}

function print(o, kind) {
  const p = $('#print');
  p.className = 'slip';
  p.innerHTML = html`<h1>${kind === 'bill' ? C.store.name : `طلب ${o.id}`}</h1>
    <p>${kind === 'bill' ? html`طلب ${o.id}<br>` : ''}${dateTime(o.created)}</p>
    <p class="big">${o.mode === 'pickup' ? 'استلام من الفرع' : `توصيل، ${o.zone}`}</p><hr>
    ${o.items.map((i) => html`<div class="r big"><span>${i.qty} × ${i.name}</span>${kind === 'bill' && html`<span>${money(i.unit * i.qty)}</span>`}</div><div>${i.detail}</div>${i.note && html`<div class="n">${i.note}</div>`}`)}
    ${o.note && html`<hr><div class="n big">${o.note}</div>`}
    ${kind === 'bill' && html`<hr><div class="r"><span>الأصناف</span><span>${money(o.subtotal)}</span></div>${o.mode === 'delivery' && html`<div class="r"><span>التوصيل</span><span>${o.fee == null ? 'يتأكد' : money(o.fee)}</span></div>`}
      <div class="r big"><span>الإجمالي</span><span>${money(total(o))}</span></div><hr>
      <div>${o.name}</div><div dir="ltr" style="text-align:right">${localPhone(o.phone)}</div><div>${o.address}</div><hr><p>${localPhone(C.store.phones[0])}</p>`}`;
  document.fonts.ready.then(() => window.print());
}

// ---------- an order taken by phone ----------
function phoneSheet() {
  phoneOrder = { items: [], mode: 'delivery', zone: C.zones.find((z) => z.on)?.id, name: '', phone: '', address: '', note: '', q: '' };
  openSheet('طلب بالتليفون', html`<form class="in" id="phone-order"></form>`, html`<div id="phone-foot"></div>`);
  paintPhone();
}
function paintPhone(focus) {
  const p = phoneOrder;
  const menu = { items: C.items, extras: C.extras, byo: C.byo };
  const lines = p.items.map((l) => ({ ...l, ...priceLine(l, menu) }));
  const sum = lines.reduce((s, l) => s + (l.error ? 0 : l.unit * l.qty), 0);
  const found = C.items.filter((i) => i.on && !i.hidden && i.price != null && (!p.q || i.name.includes(p.q)));
  const chip = (n, type, field, value, on, label = value) => html`<label class="chip"><input type="${type}" name="${field}-${n}" data-n="${n}" data-field="${field}" value="${value}" ${on ? html`checked` : ''}><span>${label}</span></label>`;
  $('#phone-order').innerHTML = html`
    ${lines.map((l, n) => {
    const i = C.items.find((x) => x.id === l.id);
    return html`<div class="line"><div class="r"><b>${i.name}</b><span class="step"><button type="button" data-act="p-less" data-n="${n}" aria-label="قلل">−</button><b class="num">${l.qty}</b><button type="button" data-act="p-more" data-n="${n}" aria-label="زود">+</button></span></div>
      ${i.spice && html`<div class="chips">${['بارد', 'حار'].map((v) => chip(n, 'radio', 'spice', v, l.spice === v))}</div>`}
      ${i.byo && html`<div class="chips">${C.byo.fillings.filter((f) => f.on).map((f) => chip(n, 'checkbox', 'fillings', f.name, l.fillings.includes(f.name)))}</div><div class="chips">${C.byo.extras.filter((f) => f.on).map((f) => chip(n, 'radio', 'addon', f.name, l.addon === f.name))}</div>`}
      ${i.extras && html`<details ${l.open ? html`open` : ''} data-n="${n}"><summary class="soft">إضافات (${l.extras.length})</summary><div class="chips" style="margin-top:8px">${C.extras.filter((e) => e.on).map((e) => chip(n, 'checkbox', 'extras', e.id, l.extras.includes(e.id), `${e.name} +${money(e.price)}`))}</div></details>`}
      ${l.error && html`<p class="err">${l.error}</p>`}</div>`;
  })}
    <label class="f">ضيف صنف<input name="q" value="${p.q}" placeholder="اكتب أول اسم الصنف" autocomplete="off"></label>
    <div class="chips">${found.slice(0, p.q ? 14 : 8).map((i) => html`<button type="button" class="btn" data-act="p-add" data-id="${i.id}">${i.name}، ${money(i.price)}</button>`)}</div>
    <div class="chips">${[['delivery', 'توصيل'], ['pickup', 'استلام']].map(([v, t]) => html`<label class="chip"><input type="radio" name="mode" value="${v}" ${p.mode === v ? html`checked` : ''}><span>${t}</span></label>`)}</div>
    <div class="two"><label class="f">الاسم<input name="name" value="${p.name}"></label><label class="f">الموبايل<input name="phone" type="tel" dir="ltr" value="${p.phone}"></label></div>
    ${p.mode === 'delivery' && html`<label class="f">المنطقة<select name="zone">${C.zones.filter((z) => z.on).map((z) => html`<option value="${z.id}" ${p.zone === z.id ? html`selected` : ''}>${z.name}</option>`)}</select></label><label class="f">العنوان<input name="address" value="${p.address}"></label>`}
    <label class="f">ملاحظات<input name="note" value="${p.note}"></label>`;
  $('#phone-foot').innerHTML = html`<p class="err" role="alert"></p><button class="btn main full" form="phone-order" ${lines.length && !lines.some((l) => l.error) ? '' : html`disabled`}>سجّل الطلب، ${money(sum)}</button>`;
  if (focus) { const i = $('#phone-order').elements[focus]; i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
  for (const d of $$('#phone-order details')) d.ontoggle = () => { p.items[d.dataset.n].open = d.open; };
}

// ---------- menu ----------
function paintMenu() {
  const left = unsure(), off = C.items.filter((i) => !i.on);
  const q = query.trim();
  const list = C.items.filter((i) => (!q || i.name.includes(q)) && (filter === 'all' || (filter === 'unsure' ? i.confirm && !i.hidden : filter === 'off' ? !i.on : i.hidden)));
  const boss = role === 'owner';
  const hidden = C.items.filter((i) => i.hidden).length;
  $('#main').innerHTML = html`<div class="bar"><h1>المنيو</h1>${boss && html`<button class="btn main" data-act="item" data-id="">صنف جديد</button>`}</div>
    ${boss && left.length > 0 && html`<div class="todo"><div><h3>${left.length} سعر محتاج تأكيدك</h3><p>الأسعار دي منقولة من صور المنيو القديمة. افتح المعلّم عليه «مش واضح» واكتب سعره، وبعدها أكّد الباقي مرة واحدة.</p></div>
      <div class="acts"><button class="btn" data-act="filter" data-f="unsure">ورّيني الأصناف دي</button><button class="btn ok" data-act="confirm-all">راجعت الأسعار الواضحة وكلها صح</button></div></div>`}
    <input class="find" id="find" type="search" placeholder="دوّر على صنف" aria-label="دوّر على صنف" value="${query}" style="margin-bottom:10px">
    <div class="filters" style="margin-bottom:14px">${[['all', 'الكل'], ['off', `خلص (${off.length})`], ...(boss ? [['unsure', `محتاج تأكيد (${left.length})`], ['hidden', `مخفي (${hidden})`]] : [])].map(([f, t]) => html`<button data-act="filter" data-f="${f}" aria-pressed="${filter === f}">${t}</button>`)}</div>
    ${boss && filter === 'all' && !q && html`<div class="acts" style="margin-bottom:18px"><button class="btn" data-act="extras">الإضافات</button><button class="btn" data-act="byo">الكريب الاختياري</button><button class="btn" data-act="cats">الأقسام</button></div>`}
    ${C.categories.map((c) => ({ c, items: list.filter((i) => i.cat === c.id) })).filter((g) => g.items.length).map((g) => html`<h2 style="margin-bottom:8px">${g.c.name}</h2><div class="sheet">${g.items.map(menuRow)}</div>`)}
    ${!list.length && html`<p class="soft">مفيش أصناف هنا.</p>`}
    ${filter !== 'hidden' && !q && html`<h2 style="margin-bottom:8px">إضافات على الأصناف</h2><div class="sheet">${C.extras.filter((e) => filter === 'all' || (filter === 'unsure' ? e.confirm : filter === 'off' && !e.on)).map((e) => html`<div class="it"><div style="flex:1"><b>${e.name}</b><span class="soft num">${money(e.price)}</span></div>${toggle('extras', e.id, e.on)}</div>`)}</div>
      ${filter === 'all' && html`<h2 style="margin-bottom:8px">حشو الكريب الاختياري</h2><div class="sheet">${['fillings', 'extras'].flatMap((k) => C.byo[k].map((f) => html`<div class="it"><b style="flex:1">${f.name}</b><label class="sw">${f.on ? 'متاح' : 'خلص'}<input type="checkbox" data-byo="${k}" value="${f.name}" ${f.on ? html`checked` : ''}></label></div>`))}</div>`}`}`;
}
const toggle = (kind, id, on) => html`<label class="sw">${on ? 'متاح' : 'خلص'}<input type="checkbox" data-on="${kind}" value="${id}" ${on ? html`checked` : ''}></label>`;
function menuRow(i) {
  const info = html`${i.photo && html`<img src="../${i.photo}" alt="" loading="lazy">`}<b>${i.name}</b><span class="soft num">${i.price == null ? 'من غير سعر' : money(i.price)}</span> ${i.confirm === 'unclear' && html`<span class="badge t">مش واضح</span>`} ${i.hidden && html`<span class="badge">مخفي</span>`}`;
  return html`<div class="it">${role === 'owner' ? html`<button class="open" data-act="item" data-id="${i.id}">${info}</button>` : html`<div style="flex:1;padding:10px 0">${info}</div>`}${toggle('items', i.id, i.on)}</div>`;
}

function itemSheet(i) {
  const v = i || { id: '', name: '', desc: '', cat: C.categories[0].id, price: null, spice: false, extras: false, hidden: false, photo: '' };
  const sw = (name, label, on) => html`<label class="sw" style="justify-content:space-between">${label}<input type="checkbox" name="${name}" ${on ? html`checked` : ''}></label>`;
  openSheet(i ? 'تعديل الصنف' : 'صنف جديد', html`<form class="in" id="item" data-id="${v.id}" data-photo="${v.photo}">
    <label class="f">السعر بالجنيه<input name="price" inputmode="decimal" dir="ltr" value="${show(v.price)}" placeholder="سيبه فاضي لو لسه متحددش"></label>
    <label class="f">الاسم<input name="name" maxlength="80" value="${v.name}" required></label>
    <label class="f">الوصف<textarea name="desc" rows="3" maxlength="240">${v.desc}</textarea></label>
    <label class="f">القسم<select name="cat">${C.categories.map((c) => html`<option value="${c.id}" ${c.id === v.cat ? html`selected` : ''}>${c.name}</option>`)}</select></label>
    <div><h3>صورة الصنف</h3><p class="soft">صوّر الأكل بتاعك بموبايلك. الصورة بتتصغّر لوحدها.</p><img id="photo-view" src="${v.photo ? `../${v.photo}` : ''}" alt="" ${v.photo ? '' : html`hidden`} style="width:140px;height:140px;object-fit:cover;border-radius:12px;margin:8px 0"><div class="acts"><label class="btn">اختار صورة<input type="file" id="photo" accept="image/*" hidden></label><button type="button" class="btn bad" data-act="photo-off" ${v.photo ? '' : html`hidden`}>شيل الصورة</button></div></div>
    ${v.byo ? '' : html`<div>${sw('spice', 'يسأل العميل: حار ولا بارد', v.spice)}${sw('extras', 'ينفع يتزود عليه إضافات', v.extras)}</div>`}${sw('hidden', 'مخفي من موقع العميل', v.hidden)}
    <p class="err" role="alert"></p></form>`, html`<button class="btn main full" form="item">احفظ</button>${i && !v.byo && html`<button class="btn bad full" data-act="item-delete" data-id="${v.id}">امسح الصنف نهائي</button>`}`);
}
async function shrink(file) {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 900 / Math.max(image.width, image.height));
  const c = document.createElement('canvas');
  c.width = Math.round(image.width * scale); c.height = Math.round(image.height * scale);
  c.getContext('2d').drawImage(image, 0, 0, c.width, c.height);
  for (const quality of [0.8, 0.65, 0.5]) {
    const blob = await new Promise((done) => c.toBlob(done, 'image/jpeg', quality));
    if (blob.size < 550_000) return blob;
  }
  throw new Error('الصورة كبيرة، اختار صورة تانية');
}

const rowsEditor = (list, price) => html`<div class="form" id="rows">${list.map((x) => editorRow(x, price))}</div><button type="button" class="btn" data-act="row-add" data-price="${price ? 1 : ''}">ضيف سطر</button>`;
const editorRow = (x, price) => html`<div class="r" style="display:flex;gap:8px" data-row="${x.id || ''}" data-on="${x.on === false ? '' : 1}"><label class="f" style="flex:1"><input name="name" aria-label="الاسم" value="${x.name}" maxlength="60"></label>${price && html`<label class="f" style="width:92px"><input name="price" aria-label="السعر بالجنيه" inputmode="decimal" dir="ltr" value="${show(x.price)}"></label>`}<button type="button" class="x" data-act="row-del" aria-label="امسح السطر">×</button></div>`;
const readRows = (root) => $$('[data-row]', root).map((r) => ({ id: r.dataset.row || undefined, on: !!r.dataset.on, name: $('[name=name]', r).value.trim(), price: $('[name=price]', r) && pounds($('[name=price]', r).value) })).filter((r) => r.name);

// ---------- reports ----------
const dayBefore = (n) => cairo(now() - n * 86_400_000).day;
const spans = { today: ['النهارده', () => [dayBefore(0), dayBefore(0)]], yesterday: ['امبارح', () => [dayBefore(1), dayBefore(1)]], week: ['آخر 7 أيام', () => [dayBefore(6), dayBefore(0)]], month: ['آخر 30 يوم', () => [dayBefore(29), dayBefore(0)]] };
async function paintReports() {
  const [from, to] = spans[span][1]();
  const main = $('#main');
  main.innerHTML = html`<div class="bar"><h1>التقارير</h1></div><div class="filters" style="margin-bottom:14px">${Object.entries(spans).map(([k, [t]]) => html`<button data-act="span" data-s="${k}" aria-pressed="${span === k}">${t}</button>`)}</div><div id="report" class="soft">بنحسب...</div>
    <div class="box"><h3>دوّر على طلب قديم</h3><form id="search" class="two"><label class="f">رقم أو اسم أو موبايل<input name="q"></label><label class="f">أو يوم معين<input name="day" type="date" value="${to}" max="${dayBefore(0)}"></label><button class="btn" style="grid-column:1/-1">دوّر</button></form><div id="found" class="board" style="margin-top:14px"></div></div>`;
  const r = await attempt(() => api(`report?from=${from}&to=${to}`));
  if (!r || tab !== 'reports') return;
  const max = Math.max(1, ...r.hours);
  $('#report').className = '';
  $('#report').innerHTML = html`<div class="figs"><div><span class="soft">مبيعات الطلبات المتسلمة، من غير التوصيل</span><strong class="num">${money(r.sales)}</strong></div>
      <div><span class="soft">طلبات اتسلمت</span><strong class="num">${r.done}</strong></div><div><span class="soft">متوسط الطلب</span><strong class="num">${r.done ? money(Math.round(r.sales / r.done / 100) * 100) : '-'}</strong></div><div><span class="soft">اتلغت</span><strong class="num">${r.cancelled}</strong></div></div>
    <div class="cols"><div class="box"><h3>أكتر أصناف اتباعت</h3>${r.items.length ? html`<table><tr><th>الصنف</th><th>العدد</th><th>المبيعات</th></tr>${r.items.slice(0, 10).map((i) => html`<tr><td>${i.name}</td><td class="num">${i.qty}</td><td class="num">${money(i.sales)}</td></tr>`)}</table>` : html`<p class="soft">هتظهر هنا بعد أول طلب يتسلم.</p>`}</div>
    <div><div class="box"><h3>الطلبات على مدار اليوم</h3><div class="hours" role="img" aria-label="${r.hours.map((n, h) => (n ? `الساعة ${h}: ${n}` : '')).filter(Boolean).join('، ') || 'مفيش طلبات'}">${r.hours.map((n) => html`<i style="height:${Math.round((n / max) * 100)}%;${n ? '' : 'background:#E4DADB'}" title="${n}"></i>`)}</div><div class="axis soft"><span>12 ص</span><span>6 ص</span><span>12 م</span><span>6 م</span><span>11 م</span></div></div>
    <div class="box"><h3>الموقع جابلك إيه</h3><table><tr><td>فتحوا الموقع</td><td class="num">${r.taps.visit || 0}</td></tr><tr><td>طلبوا من الموقع</td><td class="num">${r.web}</td></tr><tr><td>داسوا اتصال</td><td class="num">${r.taps.call || 0}</td></tr><tr><td>داسوا واتساب</td><td class="num">${r.taps.whatsapp || 0}</td></tr><tr><td>داسوا الاتجاهات</td><td class="num">${r.taps.directions || 0}</td></tr></table></div></div></div>
    <div class="box"><h3>للحسابات</h3><p class="soft">ملف بكل طلبات المدة دي، بيفتح في Excel. رسوم التوصيل في المدة: ${money(r.fees)}.</p><a class="btn" style="margin-top:10px" href="../api/admin/orders.csv?from=${from}&to=${to}" download>نزّل الملف</a></div>`;
}

// ---------- settings ----------
function paintSettings() {
  const s = C.store, left = unsure().length;
  const text = (name, label, value, more = '') => html`<label class="f">${label}<input name="${name}" value="${value}" ${more}></label>`;
  $('#main').innerHTML = html`<div class="bar"><h1>الإعدادات</h1><button class="btn" data-act="logout">خروج</button></div>
    <details class="set" ${s.published ? '' : html`open`}><summary>نشر الموقع: ${s.published ? 'منشور' : 'نسخة مقترحة'}</summary><div class="form">
      <ul class="check"><li class="${left ? '' : 'y'}">كل الأسعار متأكدة${left > 0 && ` (باقي ${left})`}</li><li class="${C.zones.some((z) => z.on && z.fee == null) ? '' : 'y'}">رسوم التوصيل مكتوبة لكل منطقة. من غيرها هتكتبها مع كل طلب</li><li class="${C.items.some((i) => i.photo) ? 'y' : ''}">في صور حقيقية لأكل المحل</li></ul>
      ${s.published ? html`<p>الموقع ظاهر في بحث جوجل من غير شريط «نسخة مقترحة».</p>` : html`<p class="soft">النشر بيشيل شريط «نسخة مقترحة» وبيسمح لجوجل يعرض الموقع. الأسعار لازم تكون متأكدة الأول.</p>`}
      <form id="publish" class="form"><label class="f">كود التفعيل<input name="code" dir="ltr" autocomplete="off" required></label><button class="btn ${s.published ? 'bad' : 'main'}">${s.published ? 'رجّعه نسخة مقترحة' : 'انشر الموقع'}</button></form></div></details>
    <details class="set"><summary>اللينك والـ QR</summary><div class="form"><p dir="ltr" style="text-align:center;font-weight:600;overflow-wrap:anywhere">${site}</p><div class="qr" id="qr"></div>
      <div class="acts"><button class="btn main" data-act="poster">اطبع QR للكاونتر</button><button class="btn" data-act="copy">انسخ رسالة للزباين</button><a class="btn wa" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(invite())}">ابعتها واتساب</a></div></div></details>
    <details class="set"><summary>بيانات المحل</summary><form id="shop" class="form">${text('name', 'اسم المحل', s.name)}${text('tagline', 'الجملة اللي تحت الاسم', s.tagline)}${text('area', 'المنطقة', s.area)}${text('address', 'العنوان بالكامل', s.address)}${text('maps', 'لينك خرائط جوجل', s.maps, html`dir="ltr"`)}
      <div class="two">${text('phone1', 'تليفون الطلبات', localPhone(s.phones[0]), html`dir="ltr" type="tel"`)}${text('phone2', 'تليفون تاني', localPhone(s.phones[1]), html`dir="ltr" type="tel"`)}</div>${text('whatsapp', 'رقم الواتساب', localPhone(s.whatsapp), html`dir="ltr" type="tel"`)}<button class="btn main">احفظ</button></form></details>
    <details class="set"><summary>مواعيد الشغل</summary><form id="hours" class="form"><label class="sw" style="justify-content:space-between">فاتحين 24 ساعة<input type="checkbox" name="all" ${s.hours.all ? html`checked` : ''}></label><div class="two" ${s.hours.all ? html`hidden` : ''}>${text('open', 'بنفتح', s.hours.open, html`type="time"`)}${text('close', 'بنقفل', s.hours.close, html`type="time"`)}</div><p class="soft">لو بتقفل بعد نص الليل اكتبها عادي، مثلًا من 12:00 م لـ 2:00 ص.</p><button class="btn main">احفظ</button></form></details>
    <details class="set"><summary>التوصيل والمناطق</summary><form id="zones" class="form"><div><label class="sw" style="justify-content:space-between">بنوصّل<input type="checkbox" name="delivery" ${s.delivery ? html`checked` : ''}></label><label class="sw" style="justify-content:space-between">استلام من الفرع<input type="checkbox" name="pickup" ${s.pickup ? html`checked` : ''}></label></div>
      <p class="soft">سيب الرسوم فاضية لو بتتحدد مع كل طلب.</p><div class="form" id="zone-rows">${C.zones.map(zoneRow)}</div><button type="button" class="btn" data-act="zone-add">ضيف منطقة</button><button class="btn main">احفظ</button></form></details>
    <details class="set"><summary>الرقم السري والكاشير</summary><form id="pin" class="form"><div class="chips"><label class="chip"><input type="radio" name="role" value="staff" checked><span>رقم الكاشير</span></label><label class="chip"><input type="radio" name="role" value="owner"><span>رقم المالك</span></label></div><p class="soft">الكاشير بيشوف الطلبات ويوقف الأصناف بس. مش بيشوف التقارير ولا الإعدادات. ${C.staffPin ? 'في رقم كاشير شغال. سيب الجديد فاضي عشان توقفه.' : 'لسه مفيش رقم كاشير.'}</p>
      ${text('pin', 'الرقم الجديد', '', html`type="password" dir="ltr" autocomplete="new-password"`)}${text('current', 'رقم المالك الحالي', '', html`type="password" dir="ltr" autocomplete="current-password" required`)}<button class="btn main">احفظ</button></form></details>
    <details class="set"><summary>تنبيهات الموبايل ده</summary><div class="form alerts">${alertsBox()}</div></details>
    <details class="set"><summary>بيانات العملاء والنسخة الاحتياطية</summary><form id="privacy" class="form">${text('keepDays', 'امسح اسم ورقم وعنوان العميل بعد كام يوم؟', s.keepDays, html`type="number" min="7" max="730" dir="ltr"`)}<p class="soft">الأرقام بتفضل في التقارير من غير بيانات العميل.</p><div class="acts"><button class="btn main">احفظ</button><a class="btn" href="../api/admin/backup.json" download>نزّل نسخة احتياطية</a></div></form></details>`;
  drawQR($('#qr'));
}
const zoneRow = (z) => html`<div class="zone" data-zone="${z.id || ''}"><label class="f">المنطقة<input name="zname" value="${z.name}"></label><label class="f">الرسوم<input name="zfee" inputmode="decimal" dir="ltr" value="${show(z.fee)}"></label><label class="f">أقل طلب<input name="zmin" inputmode="decimal" dir="ltr" value="${show(z.min) || ''}"></label><label class="sw"><input type="checkbox" name="zon" aria-label="شغالة" ${z.on === false ? '' : html`checked`}></label></div>`;
const invite = () => `${C.store.name} بقى ليه موقع. شوف المنيو واطلب توصيل أو استلام من هنا:\n${site}`;
async function drawQR(box) {
  const { default: qrcode } = await import('./qr.js');
  const q = qrcode(0, 'M');
  q.addData(site);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
  box.innerHTML = html`<svg viewBox="0 0 ${n + 8} ${n + 8}" role="img" aria-label="QR لموقع المطعم" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${n + 8}v${n + 8}H0z"/><path d="${d}"/></svg>`;
}

// ---------- sheets ----------
function openSheet(title, body, foot) {
  sheet.innerHTML = html`<div class="head"><h2>${title}</h2><button class="x" data-act="close" aria-label="اقفل">×</button></div>${body}<div class="foot">${foot}</div>`;
  if (!sheet.open) sheet.showModal();
}
const fail = (form, message) => { const e = $('.err[role=alert]', form.closest('dialog') || form); if (e) e.textContent = message; else toast(message); };

// ---------- sound, wake lock, push ----------
let sound = null, ringing = 0;
function startSound() {
  sound ||= new (window.AudioContext || window.webkitAudioContext)();
  sound.resume().then(paintTop);
}
function ring() {
  if (!C || !waiting().length || sound?.state !== 'running') return;
  const t = sound.currentTime;
  [0, 0.18, 0.36, 0.8, 0.98, 1.16].forEach((at, n) => {
    const o = sound.createOscillator(), g = sound.createGain();
    o.type = 'triangle';
    o.frequency.value = [880, 1108, 1318][n % 3];
    g.gain.setValueAtTime(0.0001, t + at);
    g.gain.exponentialRampToValueAtTime(0.9, t + at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.17);
    o.connect(g).connect(sound.destination);
    o.start(t + at);
    o.stop(t + at + 0.2);
  });
  navigator.vibrate?.([200, 100, 200]);
  ringing++;
}
const stayAwake = () => navigator.wakeLock?.request('screen').catch(() => {});
// Whether notifications work on this device is always on the screen, because a
// phone can refuse them quietly and the shop would miss orders.
const agent = navigator.userAgent;
const apple = /iPhone|iPad|iPod/.test(agent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const alerts = { known: false, on: false, problem: '', endpoint: '' };
function alertsBlocked() {
  if (/FBAN|FBAV|Instagram|; wv\)/.test(agent)) return 'اللوحة مفتوحة من جوّه تطبيق تاني. افتح اللينك من كروم نفسه وفعّل الإشعارات من هناك.';
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
    return apple ? 'على الآيفون لازم تثبّت اللوحة الأول: افتحها من سفاري، دوس زرار المشاركة، واختار «إضافة إلى الشاشة الرئيسية». بعدها افتحها من الأيقونة الجديدة وفعّل الإشعارات.' : 'المتصفح ده مش بيدعم الإشعارات. افتح اللوحة من كروم.';
  }
  if (Notification.permission === 'denied') return 'الموبايل مانع إشعارات الموقع ده. دوس على العلامة اللي جنب عنوان الموقع فوق، وافتح الأذونات، واسمح بالإشعارات. بعدها دوس «فعّل الإشعارات» تاني.';
  return '';
}
async function registerDevice() {
  const late = new Promise((_, no) => setTimeout(() => no(new Error('المتصفح ماردّش. اقفل اللوحة وافتحها وجرّب تاني.')), 10_000));
  const reg = await Promise.race([navigator.serviceWorker.ready, late]);
  const { key } = await api('push');
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription();
  // A device registered with an older key would never ring.
  const used = sub?.options?.applicationServerKey;
  if (used && String(new Uint8Array(used)) !== String(raw)) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw })
    .catch((e) => { throw new Error(`المتصفح رفض يسجّل الجهاز ده. جرّب من كروم. (${e.name})`); });
  await api('push', { endpoint: sub.endpoint });
  return sub.endpoint;
}
// Runs at every start too, so a device the server has lost registers itself again.
async function checkAlerts() {
  let problem = alertsBlocked(), endpoint = '';
  if (!problem && Notification.permission === 'granted') {
    try { endpoint = await registerDevice(); } catch (e) { problem = e.message; }
  }
  Object.assign(alerts, { known: true, on: !!endpoint, problem, endpoint });
  paintTop();
  for (const box of $$('.alerts')) box.innerHTML = alertsBox();
}
const alertsBox = () => html`<p><b class="${alerts.on ? 'yes' : 'err'}">${alerts.on ? 'الإشعارات شغالة على الجهاز ده.' : 'الإشعارات مش شغالة على الجهاز ده.'}</b></p>
  <p>${alerts.problem || (alerts.on ? 'جرّبها: دوس الزرار، ولازم يظهرلك إشعار على الجهاز ده خلال ثواني.' : 'لما يوصل طلب والصفحة مقفولة، الموبايل يرن بإشعار. فعّلها على كل جهاز لوحده.')}</p>
  <div class="acts">${alerts.on ? html`<button type="button" class="btn main" data-act="push-test">ابعت إشعار تجربة</button>` : html`<button type="button" class="btn main" data-act="push">فعّل الإشعارات</button>`}<button type="button" class="btn" data-act="install" ${installer ? '' : html`hidden`}>ثبّت اللوحة على الموبايل</button></div>`;
async function enablePush(b) {
  b.disabled = true;
  if (!alertsBlocked()) await Notification.requestPermission();
  await checkAlerts();
  toast(alerts.on ? 'الإشعارات شغالة على الجهاز ده' : 'الإشعارات لسه مش شغالة. اقرا السبب المكتوب.');
}
async function testPush(b) {
  b.disabled = true;
  if (!await attempt(() => api('push/test', { endpoint: alerts.endpoint }), 'اتبعت. لو ماظهرش، راجع إعدادات إشعارات المتصفح في الموبايل.')) await checkAlerts();
  b.disabled = false;
}

// ---------- live updates ----------
// Every check counts toward the host's monthly limit, so checks slow down when the
// shop is quiet or the page is in the background.
let syncing = false, busyAt = Date.now();
const pace = () => (document.hidden ? 30_000 : Date.now() - busyAt < 1_800_000 ? 10_000 : 15_000);
const loop = () => setTimeout(async () => { await sync(); loop(); }, pace());
async function sync() {
  if (!C || syncing) return;
  syncing = true;
  try {
    const before = waiting().length;
    const r = await api('sync?since=' + seq);
    skew = r.now - Date.now();
    misses = 0;
    if (r.orders.length) busyAt = Date.now();
    seq = r.seq;
    for (const o of r.orders) orders.set(o.id, o);
    orders = new Map([...orders].sort((a, b) => a[0] - b[0]));
    if (r.rev !== C.rev) { C = await api('config'); if (tab === 'menu' && !sheet.open && document.activeElement?.id !== 'find') paintMenu(); }
    if (r.orders.length && tab === 'orders') paintOrders();
    if (waiting().length > before) ring();
  } catch (e) { if (!e.status) misses++; } finally { syncing = false; }
  if (C) paintTop();
}
const took = (o) => { orders.set(o.id, { ...orders.get(o.id), ...o }); paintOrders(); paintTop(); };
async function reload(done) { C = await api('config'); paint(); if (done) toast(done); }

const actions = {
  close: () => sheet.close(),
  forgot: () => login(false),
  'back-login': () => login(true),
  tab: (b) => { tab = b.dataset.tab; for (const x of $$('.nav button')) x.setAttribute('aria-current', x.dataset.tab === tab); paint(); scrollTo(0, 0); },
  sound: () => startSound(),
  accept: (b) => acceptSheet(orders.get(+b.dataset.id)),
  cancel: (b) => cancelSheet(findOrder(b.dataset.id)),
  print: (b) => print(findOrder(b.dataset.id), b.dataset.kind),
  async move(b) { b.disabled = true; const o = await attempt(() => api(`orders/${b.dataset.id}/${b.dataset.step}`, {})); if (o) took(o); else { b.disabled = false; sync(); } },
  test: async () => { const o = await attempt(() => api('orders/test', {})); if (o) { took(o); ring(); } },
  phone: phoneSheet,
  'p-add': (b) => { phoneOrder.items.push({ id: b.dataset.id, qty: 1, spice: 'بارد', extras: [], fillings: [], addon: '', note: '' }); phoneOrder.q = ''; paintPhone(); },
  'p-more': (b) => { phoneOrder.items[b.dataset.n].qty++; paintPhone(); },
  'p-less': (b) => { if (--phoneOrder.items[b.dataset.n].qty < 1) phoneOrder.items.splice(b.dataset.n, 1); paintPhone(); },
  pause() {
    const s = C.store;
    if (s.paused) return attempt(async () => { C.store = await api('pause', { paused: false }); paintTop(); }, 'رجعنا نستقبل طلبات');
    openSheet('نوقف الطلبات؟', html`<form class="in" id="pause"><p>العميل هيشوف الرسالة دي ومش هيقدر يطلب لحد ما ترجّعها.</p><label class="f">الرسالة<input name="note" maxlength="140" value="وقفنا الطلبات شوية بسبب الضغط. جرّب بعد شوية أو كلمنا."></label></form>`, html`<button class="btn main full" form="pause">وقّف الطلبات</button>`);
  },
  filter: (b) => { filter = b.dataset.f; paintMenu(); },
  item: (b) => itemSheet(C.items.find((i) => i.id === b.dataset.id)),
  async 'item-delete'(b) { if (confirm('نمسح الصنف ده نهائي؟ لو خلصان النهارده بس، وقّفه بدل ما تمسحه.') && await attempt(() => api('items/' + b.dataset.id, undefined, 'DELETE'))) { sheet.close(); reload('الصنف اتمسح'); } },
  'photo-off': (b) => { $('#item').dataset.photo = ''; $('#photo-view').hidden = true; b.hidden = true; },
  async 'confirm-all'() { if (confirm('كل الأسعار الواضحة اللي في المنيو صح النهارده؟') && await attempt(() => api('confirm-prices', {}))) reload('الأسعار اتأكدت'); },
  extras: () => openSheet('الإضافات', html`<form class="in" id="extras">${rowsEditor(C.extras, true)}<p class="err" role="alert"></p></form>`, html`<button class="btn main full" form="extras">احفظ</button>`),
  cats: () => openSheet('أقسام المنيو', html`<form class="in" id="cats">${rowsEditor(C.categories)}<p class="err" role="alert"></p></form>`, html`<button class="btn main full" form="cats">احفظ</button>`),
  byo: () => openSheet('الكريب الاختياري', html`<form class="in" id="byo"><p class="soft">كل اختيار في سطر. السعر بيتعدل من الصنف نفسه.</p><label class="f">الحشو<textarea name="fillings" rows="9">${C.byo.fillings.map((f) => f.name).join('\n')}</textarea></label><label class="f">الإضافات<textarea name="extras" rows="6">${C.byo.extras.map((f) => f.name).join('\n')}</textarea></label><p class="err" role="alert"></p></form>`, html`<button class="btn main full" form="byo">احفظ</button>`),
  'row-add': (b) => { $('#rows').insertAdjacentHTML('beforeend', editorRow({ name: '', price: null }, !!b.dataset.price)); $('#rows').lastElementChild.querySelector('input').focus(); },
  'row-del': (b) => b.closest('[data-row]').remove(),
  'zone-add': () => { $('#zone-rows').insertAdjacentHTML('beforeend', zoneRow({ name: '', fee: null, min: 0 })); $('#zone-rows').lastElementChild.querySelector('input').focus(); },
  span: (b) => { span = b.dataset.s; paintReports(); },
  async poster() {
    const p = $('#print');
    p.className = 'poster';
    p.innerHTML = html`<h1>${C.store.name}</h1><p>افتح الكاميرا وشوف المنيو واطلب</p><div id="print-qr"></div><p dir="ltr">${site.replace(/^https?:\/\/|\/$/g, '')}</p>`;
    await drawQR($('#print-qr'));
    window.print();
  },
  copy: () => attempt(() => navigator.clipboard.writeText(invite()), 'الرسالة اتنسخت'),
  push: enablePush,
  'push-test': testPush,
  alerts: () => openSheet('تنبيهات الجهاز ده', html`<div class="in form alerts">${alertsBox()}</div>`, html`<button class="btn full" data-act="no-alerts">مش محتاجها على الجهاز ده</button>`),
  'no-alerts': () => { localStorage.setItem('hc-no-alerts', '1'); sheet.close(); paintTop(); },
  install: async () => { await installer?.prompt(); installer = null; paintSettings(); },
  async logout() { await attempt(() => api('logout', {})); C = null; start(); },
};
const findOrder = (id) => orders.get(+id) || paintReports.found?.find((o) => o.id === +id);

const forms = {
  async login(f) { await enter('login', { pin: latinDigits(f.pin.value) }, f); },
  async setup(f) { await enter('setup', { code: f.code.value, pin: latinDigits(f.pin.value) }, f); },
  async accept(f, form) {
    const fee = f.fee ? pounds(f.fee.value) : undefined;
    if (f.fee && fee === null) return fail(form, 'اكتب رسوم التوصيل. اكتب 0 لو مجاني.');
    took(await api(`orders/${form.dataset.id}/accept`, { minutes: +f.minutes.value, fee }));
    sheet.close();
  },
  async cancel(f, form) { took(await api(`orders/${form.dataset.id}/cancel`, { reason: f.reason.value })); sheet.close(); },
  async pause(f) { C.store = await api('pause', { paused: true, note: f.note.value }); sheet.close(); paintTop(); toast('الطلبات متوقفة'); },
  async 'phone-order'(f, form) {
    const p = phoneOrder;
    if (p.phone && !mobile(p.phone)) return fail(form, 'رقم الموبايل مش صحيح');
    took(await api('orders', { items: p.items, mode: p.mode, zone: p.zone, name: p.name, phone: p.phone, address: p.address, note: p.note }));
    sheet.close();
  },
  async item(f, form) {
    const price = pounds(f.price.value);
    if (price === null && f.price.value.trim()) return fail(form, 'السعر لازم يكون رقم');
    const b = { name: f.name.value, desc: f.desc.value, cat: f.cat.value, price, hidden: f.hidden.checked, photo: form.dataset.photo };
    if (f.spice) { b.spice = f.spice.checked; b.extras = f.extras.checked; }
    await api('items' + (form.dataset.id ? '/' + form.dataset.id : ''), b);
    sheet.close();
    await reload('اتحفظ وظهر للعميل');
  },
  async extras(f, form) { await api('extras', { extras: readRows(form) }); sheet.close(); await reload('الإضافات اتحفظت'); },
  async cats(f, form) { await api('categories', { categories: readRows(form) }); sheet.close(); await reload('الأقسام اتحفظت'); },
  async byo(f) { await api('byo', { fillings: f.fillings.value.split('\n'), extras: f.extras.value.split('\n') }); sheet.close(); await reload('الكريب الاختياري اتحفظ'); },
  async search(f) {
    const list = await api(f.q.value.trim() ? `orders?q=${encodeURIComponent(latinDigits(f.q.value.trim()))}` : `orders?day=${f.day.value}`);
    paintReports.found = list;
    $('#found').innerHTML = list.length ? html`${list.map(card)}` : html`<p class="soft">مفيش طلبات بالبيانات دي.</p>`;
  },
  async publish(f) { const on = !C.store.published; await api('publish', { code: f.code.value, published: on }); await reload(on ? 'الموقع اتنشر' : 'رجع نسخة مقترحة'); },
  async shop(f) { await api('store', { name: f.name.value, tagline: f.tagline.value, area: f.area.value, address: f.address.value, maps: f.maps.value.trim(), phones: [f.phone1.value, f.phone2.value], whatsapp: f.whatsapp.value }); C = await api('config'); toast('بيانات المحل اتحفظت'); },
  async hours(f) { await api('store', { hours: { all: f.all.checked, open: f.open.value, close: f.close.value } }); C = await api('config'); paintTop(); toast('المواعيد اتحفظت'); },
  async zones(f, form) {
    const zones = $$('[data-zone]', form).map((r) => ({ id: r.dataset.zone, name: $('[name=zname]', r).value.trim(), fee: pounds($('[name=zfee]', r).value), min: pounds($('[name=zmin]', r).value) || 0, on: $('[name=zon]', r).checked })).filter((z) => z.name);
    await api('store', { delivery: f.delivery.checked, pickup: f.pickup.checked });
    await api('zones', { zones });
    C = await api('config');
    toast('التوصيل اتحفظ');
  },
  async pin(f, form) { await api('pin', { role: f.role.value, pin: latinDigits(f.pin.value), current: latinDigits(f.current.value) }); form.reset(); C = await api('config'); toast('الرقم السري اتغير'); },
  async privacy(f) { await api('store', { keepDays: +f.keepDays.value }); C = await api('config'); toast('اتحفظ'); },
};
async function enter(path, body, f) {
  try { await api(path, body); startSound(); await start(); } catch (e) { $('.login .err').textContent = e.message; f.pin.value = ''; f.pin.focus(); }
}

document.addEventListener('click', (e) => {
  if (C && sound?.state !== 'running') startSound(); // browsers allow sound only after a tap
  const b = e.target.closest('[data-act]');
  if (b) return actions[b.dataset.act](b);
  if (e.target === sheet) sheet.close();
});
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target, buttons = [...$$('button:not([type=button])', form), ...$$(`button[form="${form.id}"]`)];
  for (const b of buttons) b.disabled = true;
  // form.elements is used because a field called "name" would hide form.name.
  try { await forms[form.id](Object.fromEntries([...form.elements].filter((x) => x.name).map((x) => [x.name, form.elements[x.name]])), form); } catch (x) { fail(form, x.status ? x.message : 'النت مقطوع. جرّب تاني.'); if (x.status === 409) sync(); }
  for (const b of buttons) b.disabled = false;
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.dataset.on || t.dataset.byo) {
    const on = t.checked;
    const ok = await attempt(() => (t.dataset.on ? api(`${t.dataset.on}/${t.value}/on`, { on }) : api('byo/on', { list: t.dataset.byo, name: t.value, on })), on ? 'رجع متاح للعميل' : 'اتوقف، والعميل مش هيقدر يطلبه');
    if (!ok) { t.checked = !on; return; }
    if (t.dataset.on) C[t.dataset.on].find((x) => x.id === t.value).on = on; else C.byo[t.dataset.byo].find((x) => x.name === t.value).on = on;
    t.parentElement.firstChild.textContent = on ? 'متاح' : 'خلص';
  }
  if (t.id === 'photo' && t.files[0]) {
    const r = await attempt(async () => api('photo', await shrink(t.files[0])), 'الصورة جاهزة، دوس احفظ');
    if (r) { $('#item').dataset.photo = r.photo; $('#photo-view').src = '../' + r.photo; $('#photo-view').hidden = false; $('[data-act=photo-off]').hidden = false; }
  }
  if (t.form?.id === 'hours' && t.name === 'all') $('#hours .two').hidden = t.checked;
  if (t.form?.id === 'phone-order') {
    const p = phoneOrder, { n, field } = t.dataset;
    if (field === 'spice' || field === 'addon') p.items[n][field] = t.value;
    else if (field) p.items[n][field] = t.checked ? [...p.items[n][field], t.value] : p.items[n][field].filter((x) => x !== t.value);
    else return t.name === 'mode' ? (p.mode = t.value, paintPhone()) : (t.name !== 'q' && (p[t.name] = t.value));
    const y = $('.in', sheet).scrollTop;
    paintPhone();
    $('.in', sheet).scrollTop = y;
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'find') { query = e.target.value; paintMenu(); const f = $('#find'); f.focus(); f.setSelectionRange(query.length, query.length); }
  if (e.target.form?.id === 'phone-order') {
    if (e.target.name === 'q') { phoneOrder.q = e.target.value.trim(); paintPhone('q'); } else if (e.target.name in phoneOrder && !e.target.dataset.field) phoneOrder[e.target.name] = e.target.value;
  }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && C) { sync(); stayAwake(); } });
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installer = e; });

async function start() {
  try {
    const me = await api('me');
    if (!me.role) return login(me.ready);
    role = me.role;
    C = await api('config');
    orders = new Map(); seq = 0;
    frame();
    await sync();
    if (tab === 'orders') paintOrders();
    stayAwake();
    checkAlerts();
  } catch (e) {
    app.innerHTML = html`<div class="login"><form><h1>اللوحة مش متاحة</h1><p>${e.network ? 'النسخة دي من غير سيرفر. افتح لينك اللوحة الأصلي.' : 'راجع النت وافتح الصفحة تاني.'}</p></form></div>`;
  }
}
// The first address of this site was on GitHub Pages, which has no server.
// It sends people on to the real one.
if (location.hostname.endsWith('.github.io')) location.replace('https://heart-crepe.vercel.app/owner/');
else {
  loop();
  setInterval(ring, 5000);
  setInterval(() => { if (C && tab === 'orders' && !sheet.open) paintOrders(); }, 60_000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  start();
}
