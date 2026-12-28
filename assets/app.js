// Customer page: menu, basket, ordering and following an order.
import { cairo, clock, hourLabel, html, isOpen, localPhone, mobile, money, priceLine, statusNames, waLink } from './shared.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const store = {
  get(k, fallback) { try { return JSON.parse(localStorage.getItem('hc-' + k)) ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem('hc-' + k, JSON.stringify(v)); } catch { /* private mode: the page still works */ } },
};

let S;                       // the live menu and shop settings
let offlineShop = false;     // true when there is no server behind the page: orders go by WhatsApp
let skew = 0;                // difference between this phone's clock and the server
let basket = store.get('basket', []);
let mine = store.get('orders', []);
let me = store.get('me', {});
let mode = store.get('mode', 'delivery');
let editing = null;          // the item open in the sheet
let tracked = null;
let account = null;          // the signed-in customer: { name, saved, orders }
const pick = { fillings: [], addon: '', spice: 'بارد' };

const now = () => Date.now() + skew;
const open = () => isOpen(S.store.hours, now());
const blocked = () => (S.store.paused ? S.store.pauseNote || 'وقفنا الطلبات شوية بسبب الضغط. جرّب بعد شوية أو كلمنا.' : !open() ? `قافلين دلوقتي. بنفتح ${hourLabel(S.store.hours.open)}.` : '');

async function api(path, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch('api/' + path, body === undefined
      ? { signal: ctl.signal }
      : { method: 'POST', headers: { 'content-type': 'application/json', 'x-hc': '1' }, body: JSON.stringify(body), signal: ctl.signal });
    if (!(res.headers.get('content-type') || '').includes('json')) throw Object.assign(new Error('no server'), { network: true });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status, ...data });
    return data;
  } catch (e) {
    if (!e.status) e.network = true;
    throw e;
  } finally { clearTimeout(timer); }
}

function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2400);
}
const tap = (kind) => { if (!offlineShop) api('tap', { kind }).catch(() => {}); };

// ---------- page ----------
function hello() {
  const { store: s } = S;
  const time = clock(now());
  const line = s.paused ? 'ارجع لنا بعد شوية.' : open() ? `${s.name} فاتح.` : `هنفتح ${hourLabel(s.hours.open)}.`;
  $('#hello').innerHTML = html`<span class="clock num">الساعة ${time}</span> وجعان؟ <span class="stick">${line}</span>`;
  const stop = blocked();
  $('#notice').hidden = !stop;
  $('#notice').textContent = stop;
}

function paint() {
  const { store: s } = S;
  $('#proposal').hidden = s.published;
  document.title = `${s.name} | منيو وطلب أونلاين، ${s.area}`;
  for (const e of $$('[data-t]')) e.textContent = s[e.dataset.t];
  const ways = s.delivery && s.pickup ? 'توصيل أو استلام من الفرع' : s.delivery ? 'توصيل لحد بابك' : 'استلام من الفرع';
  $('#lead').textContent = `${s.address}. ${ways}، والدفع عند الاستلام.`;
  const links = { call: `tel:${s.phones[0]}`, whatsapp: waLink(s.whatsapp, `مساء الخير يا ${s.name}، عايز أسأل عن `), directions: s.maps };
  for (const a of $$('[data-link]')) a.href = links[a.dataset.link];
  hello();

  $('#facts').innerHTML = html`
    <div><dt>العنوان</dt><dd>${s.address}</dd></div>
    <div><dt>التليفون</dt><dd>${s.phones.map((p) => html`<a data-link="call" href="tel:${p}" class="num" dir="ltr">${localPhone(p)}</a><br>`)}</dd></div>
    <div><dt>المواعيد</dt><dd>${s.hours.all ? '24 ساعة، كل يوم' : `كل يوم من ${hourLabel(s.hours.open)} لـ ${hourLabel(s.hours.close)}`}</dd></div>`;
  const known = S.zones.filter((z) => z.fee != null);
  $('#faq').innerHTML = html`
    <details><summary>بتفتحوا وتقفلوا امتى؟</summary><p>${s.hours.all ? 'فاتحين 24 ساعة كل يوم.' : `كل يوم من ${hourLabel(s.hours.open)} لـ ${hourLabel(s.hours.close)}.`}</p></details>
    ${canSignIn() && html`<details><summary>لازم أعمل حساب عشان أطلب؟</summary><p>لأ. لو دخلت بحساب جوجل، بياناتك بتتملى لوحدها وبتلاقي طلباتك على أي موبايل. ومن غيره بتطلب عادي.</p></details>`}
    ${s.delivery && html`<details><summary>التوصيل فين وبكام؟</summary><p>${S.zones.map((z) => z.name).join('، ')}. ${known.length === S.zones.length ? known.map((z) => `${z.name}: ${money(z.fee)}`).join('، ') + '.' : 'رسوم التوصيل بنأكدها معاك قبل ما نبدأ نحضر الطلب.'}</p></details>`}
    <details><summary>الدفع إزاي؟</summary><p>كاش عند الاستلام. مفيش دفع أونلاين ومش بنطلب بيانات كارت.</p></details>
    <details><summary>أقدر ألغي الطلب؟</summary><p>أيوه من صفحة متابعة الطلب، طول ما المطعم لسه مأكدوش. بعد كده كلمنا تليفون.</p></details>`;
  $('#foot').innerHTML = html`${s.name}، ${s.address}. <a data-link="call" class="num" dir="ltr" href="tel:${s.phones[0]}">${localPhone(s.phones[0])}</a><br>صور الأقسام توضيحية. بنستخدم اسمك ورقمك وعنوانك لتوصيل طلبك بس، وبيتمسحوا بعد ${s.keepDays} يوم${canSignIn() && ' من آخر طلب ليك'}.`;
  paintMe();
  paintMenu();
  paintBasketButton();
}

const inBasket = (id) => basket.filter((l) => l.id === id).reduce((n, l) => n + l.qty, 0);

function row(i) {
  const n = inBasket(i.id);
  if (i.price == null) {
    return html`<li><a class="row" data-link="ask" target="_blank" rel="noopener" href="${waLink(S.store.whatsapp, `مساء الخير، ${i.name} بكام النهارده؟`)}">
      <span class="t"><b>${i.name}</b><span class="d">${i.desc}</span><span class="tag">السعر يتأكد مع المحل، اسأل واتساب</span></span></a></li>`;
  }
  const label = html`${i.photo && html`<img src="${i.photo}" alt="" loading="lazy" width="82" height="82">`}
    <span class="t"><b>${i.name}</b><span class="d">${i.desc}</span><span class="p num">${money(i.price)} ${i.unsure && html`<span class="tag">يتأكد مع صاحب المحل</span>`}</span></span>`;
  if (!i.on) return html`<li><div class="row off">${label}<span class="tag">خلص النهارده</span></div></li>`;
  return html`<li><button class="row" data-act="open" data-id="${i.id}">${label}<span class="plus ${n ? 'count' : ''}" aria-label="${n ? `${n} في السلة` : 'ضيف'}">${n || '+'}</span></button></li>`;
}

const plain = (s) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[\u064b-\u0652ـ]/g, '');

function paintMenu() {
  const q = plain($('#search').value.trim());
  const groups = S.categories.map((c) => ({ ...c, list: S.items.filter((i) => i.cat === c.id && (!q || plain(`${i.name} ${i.desc} ${c.name}`).includes(q))) })).filter((c) => c.list.length);
  $('#tabs').innerHTML = html`${groups.map((c) => html`<li><a href="#cat-${c.id}">${c.name}</a></li>`)}`;
  $('#list').innerHTML = groups.length ? html`${groups.map((c) => (c.list.some((i) => i.byo) && !q ? builder(c) : html`
    <section class="wrap cat" id="cat-${c.id}">
      <h2>${c.name}</h2>
      ${c.photo && !q && html`<figure><img src="${c.photo}" alt="" loading="lazy" width="560" height="420"><figcaption>صورة توضيحية</figcaption></figure>`}
      <ul class="rows">${c.list.map(row)}</ul>
    </section>`))}` : html`<p class="wrap none">مفيش صنف بالاسم ده. جرّب «كريب» أو «برجر»، أو كلمنا واتساب.</p>`;
  if ($('#byo')) paintCone();
  watchTabs();
}

let spy;
function watchTabs() {
  spy?.disconnect();
  const bar = $('#tabs');
  spy = new IntersectionObserver((entries) => {
    const seen = entries.filter((e) => e.isIntersecting).at(-1);
    if (!seen) return;
    for (const a of $$('a', bar)) {
      const on = a.hash === '#' + seen.target.id;
      if (on && a.getAttribute('aria-current') !== 'true') bar.scrollTo({ left: a.offsetLeft - bar.clientWidth / 2 + a.clientWidth / 2, behavior: 'smooth' });
      a.setAttribute('aria-current', on);
    }
  }, { rootMargin: '-140px 0px -70% 0px' });
  for (const s of $$('#list > section')) spy.observe(s);
}

// ---------- build your own crepe ----------
const colours = [['استربس', '#E9A24A'], ['زنجر', '#E2702A'], ['شاورما', '#C98B52'], ['شيش', '#EFC36F'], ['فاهيتا', '#E58A5B'], ['برجر', '#A9694A'], ['سجق', '#C4574A'], ['سوسيس', '#E58377'], ['بانيه', '#F0B65A'], ['بطاطس', '#FFD766'], ['تركي', '#F3B6A6'], ['روز', '#D98C86'], ['موتزاريلا', '#FFF3D6'], ['شيدر', '#FFB733'], ['زيتون', '#9DAA5B'], ['هالبينو', '#8DBB57'], ['رانش', '#FBF3E4'], ['خضار', '#A6CB6B']];
const colour = (name) => colours.find(([k]) => name.includes(k))?.[1] || '#F0C08A';

function builder(c) {
  const item = c.list[0];
  const { count, fillings, extras } = S.byo;
  const chip = (type, name, group, checked, on = true) => html`<label class="chip"><input type="${type}" name="${group}" value="${name}" ${checked ? html`checked` : ''} ${on ? '' : html`disabled`}><span>${name}${!on && ' (خلص)'}</span></label>`;
  return html`<section class="wine byo" id="cat-${c.id}"><div class="wrap">
    <div class="cone" id="cone"></div>
    <form id="byo" style="display:grid;gap:20px">
      <div><h2>اعمل كريبك بنفسك</h2><p class="say">${count} حشوات وإضافة واحدة، والسعر ثابت.</p></div>
      <fieldset><legend id="byo-n"></legend><div class="chips">${fillings.map((f) => chip('checkbox', f.name, 'filling', pick.fillings.includes(f.name), f.on))}</div></fieldset>
      <fieldset><legend>الإضافة</legend><div class="chips">${extras.map((f) => chip('radio', f.name, 'addon', pick.addon === f.name, f.on))}</div></fieldset>
      <fieldset><legend>حار ولا بارد؟</legend><div class="chips">${['بارد', 'حار'].map((v) => chip('radio', v, 'spice', pick.spice === v))}</div></fieldset>
      <div class="end"><span class="num">${item.price == null ? '' : money(item.price)}</span><button class="btn go" ${item.on && item.price != null ? '' : html`disabled`}>${item.on ? 'ضيفه للسلة' : 'خلص النهارده'}</button></div>
    </form></div></section>`;
}

function paintCone() {
  const { count } = S.byo;
  $('#byo-n').textContent = `الحشو: اخترت ${pick.fillings.length} من ${count}`;
  for (const i of $$('#byo [name=filling]')) if (!S.byo.fillings.find((f) => f.name === i.value && !f.on)) i.disabled = !i.checked && pick.fillings.length >= count;
  const top = 78, height = 176 / count;
  const layers = Array.from({ length: count }, (_, n) => {
    const y = top + 176 - (n + 1) * height;
    const name = pick.fillings[n];
    return name
      ? html`<g class="fill"><rect x="0" y="${y}" width="300" height="${height + 0.6}" fill="${colour(name)}"/><path d="M0 ${y + 3}q18 -8 36 0t36 0 36 0 36 0 36 0 36 0 36 0 36 0 36 0" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="4"/><text x="150" y="${y + height / 2 + 6}">${name}</text></g>`
      : html`<g class="empty"><rect x="0" y="${y}" width="300" height="${height}" fill="#6D1526"/><path d="M0 ${y}h300" stroke="#8E3041" stroke-width="1.500" stroke-dasharray="5 6"/><text x="150" y="${y + height / 2 + 6}">حشوة ${n + 1}</text></g>`;
  });
  $('#cone').innerHTML = html`<svg viewBox="0 0 300 386" role="img" aria-label="كريبك: ${pick.fillings.join('، ') || 'لسه فاضي'}${pick.addon && '، وعليه ' + pick.addon}">
    <defs><clipPath id="cc"><path d="M22 78H278L173 364Q150 390 127 364Z"/></clipPath>
    <pattern id="stripes" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(28)"><rect width="22" height="22" fill="#fff"/><rect width="11" height="22" fill="#E4C9C4"/></pattern></defs>
    ${pick.addon && html`<g class="fill"><path d="M26 82C20 50 58 52 66 40 84 14 112 34 128 26 152 8 180 20 196 32 222 24 238 46 262 48 284 56 282 72 274 82Z" fill="${colour(pick.addon)}"/><text x="150" y="64">${pick.addon}</text></g>`}
    <g clip-path="url(#cc)">${layers}<rect x="0" y="254" width="300" height="132" fill="url(#stripes)"/><path d="M0 254h300" stroke="#fff" stroke-width="5"/></g>
    <path d="M22 78H278L173 364Q150 390 127 364Z" fill="none" stroke="#F2C27B" stroke-width="13" stroke-linejoin="round"/>
    <path d="M22 78H278L173 364Q150 390 127 364Z" fill="none" stroke="#B9702E" stroke-width="5" stroke-linejoin="round" stroke-dasharray="9 44 4 30 16 58" opacity=".8"/>
    <path d="M150 336c-17-13-28-22-28-36 0-17 21-21 28-7 7-14 28-10 28 7 0 14-11 23-28 36Z" fill="#5B0F1D"/>
  </svg>`;
}

// ---------- one item ----------
function openItem(id) {
  const i = S.items.find((x) => x.id === id);
  if (i.byo) { $('#search').value = ''; paintMenu(); $('#cat-byo, .byo').scrollIntoView(); return; }
  editing = { id, qty: 1, spice: 'بارد', extras: [], note: '' };
  const d = $('#item');
  d.innerHTML = html`<div class="head"><h2 id="item-t">${i.name}</h2><button class="x" data-act="close" aria-label="اقفل">×</button></div>
    <form class="in" id="item-form">
      ${i.photo && html`<img src="${i.photo}" alt="${i.name}">`}
      ${i.desc && html`<p>${i.desc}</p>`}
      ${i.spice && html`<fieldset><legend>حار ولا بارد؟</legend><div class="chips">${['بارد', 'حار'].map((v, n) => html`<label class="chip"><input type="radio" name="spice" value="${v}" ${n ? '' : html`checked`}><span>${v}</span></label>`)}</div></fieldset>`}
      ${i.extras && S.extras.length > 0 && html`<fieldset><legend>تحب تزود حاجة؟</legend>${S.extras.map((e) => html`<label class="opt"><input type="checkbox" name="extra" value="${e.id}"><span>${e.name}</span><span class="num">+${money(e.price)}</span></label>`)}</fieldset>`}
      <label class="f">ملاحظة للمطبخ<input name="note" maxlength="140" placeholder="مثلاً: من غير بصل" autocomplete="off"></label>
    </form>
    <div class="foot"><div class="pair"><span class="step"><button type="button" data-act="less" aria-label="قلل">−</button><b class="num" id="qty">1</b><button type="button" data-act="more" aria-label="زود">+</button></span><button class="btn main" form="item-form" id="add"></button></div></div>`;
  paintAdd();
  d.showModal();
}
function paintAdd() {
  const p = priceLine(editing, S);
  $('#qty').textContent = editing.qty;
  $('#add').textContent = p.error ? 'خلص النهارده' : `ضيف للسلة، ${money(p.unit * editing.qty)}`;
  $('#add').disabled = !!p.error;
}
function addLine(line) {
  const sig = (l) => JSON.stringify([l.id, l.spice, [...(l.extras || [])].sort(), [...(l.fillings || [])].sort(), l.addon, l.note]);
  const twin = basket.find((l) => sig(l) === sig(line));
  if (twin) twin.qty = Math.min(50, twin.qty + line.qty); else basket.push(line);
  saveBasket();
}
function saveBasket() { store.set('basket', basket); paintBasketButton(); }

// ---------- basket and checkout ----------
const priced = () => basket.map((l) => ({ ...l, ...priceLine(l, S) }));
const subtotal = (lines) => lines.reduce((s, l) => s + (l.error ? 0 : l.unit * l.qty), 0);

function paintBasketButton() {
  const n = basket.reduce((s, l) => s + l.qty, 0);
  const sum = subtotal(priced());
  for (const e of $$('.cart-label')) {
    e.innerHTML = n ? html`<span>السلة (${n})</span> <span class="num">${money(sum)}</span>` : 'السلة فاضية';
    e.closest('button').classList.toggle('has', n > 0);
  }
}

function openCart() {
  paintCart();
  const d = $('#cart');
  if (!d.open) d.showModal();
}
function paintCart(message = '') {
  const d = $('#cart'), s = S.store;
  const scroll = $('.in', d)?.scrollTop || 0;
  const lines = priced(), sum = subtotal(lines);
  if (!basket.length) {
    d.innerHTML = html`<div class="head"><h2 id="cart-t">السلة فاضية</h2><button class="x" data-act="close" aria-label="اقفل">×</button></div>
      <div class="in"><p>اختار من المنيو والصنف هيظهر هنا.</p><button class="btn main" data-act="close">ارجع للمنيو</button>
      ${mine.length > 0 && html`<div><p class="hint">طلباتك اللي فاتت</p>${mine.map((o) => html`<button class="row" data-act="track" data-token="${o.token}"><span class="t"><b>طلب رقم ${o.no}</b><span class="d">${o.text}</span></span></button>`)}</div>`}</div>`;
    return;
  }
  if (!s[mode]) mode = s.delivery ? 'delivery' : 'pickup';
  const zone = S.zones.find((z) => z.id === me.zone) || S.zones[0];
  const fee = mode === 'pickup' ? 0 : zone?.fee;
  const short = mode === 'delivery' && zone && sum < zone.min;
  const stop = blocked() || (lines.some((l) => l.error) ? 'شيل الأصناف اللي خلصت عشان تكمل.' : short ? `أقل طلب للتوصيل في ${zone.name} هو ${money(zone.min)}.` : '');
  d.innerHTML = html`<div class="head"><h2 id="cart-t">طلبك</h2><button class="x" data-act="close" aria-label="اقفل">×</button></div>
    <form class="in" id="checkout" novalidate>
      <div>${lines.map((l, n) => html`<div class="ln">
        <div><b>${l.name || S.items.find((i) => i.id === l.id)?.name || 'صنف قديم'}</b><small>${l.detail}</small>${l.note && html`<small>ملاحظة: ${l.note}</small>`}${l.error && html`<small class="err">${l.error}</small>`}</div>
        <span class="num">${l.error ? '' : money(l.unit * l.qty)}</span>
        ${l.error ? html`<span></span>` : html`<span class="step"><button type="button" data-act="minus" data-n="${n}" aria-label="قلل">−</button><b class="num">${l.qty}</b><button type="button" data-act="plus" data-n="${n}" aria-label="زود">+</button></span>`}
        <button type="button" class="rm" data-act="remove" data-n="${n}">شيله</button></div>`)}</div>
      ${s.delivery && s.pickup && html`<div class="chips" role="radiogroup" aria-label="طريقة الاستلام">${[['delivery', 'توصيل'], ['pickup', 'هستلم من الفرع']].map(([v, t]) => html`<label class="chip"><input type="radio" name="mode" value="${v}" ${mode === v ? html`checked` : ''}><span>${t}</span></label>`)}</div>`}
      ${canSignIn() && (account
    ? html`<div class="ask"><span>داخل بحسابك. البيانات دي هتتحفظ مع الطلب.</span><button type="button" data-act="account">حسابي</button></div>`
    : html`<div class="ask"><span>تحب بياناتك تتملى لوحدها كل مرة؟</span><button type="button" data-act="account">ادخل بجوجل</button></div>`)}
      <label class="f">الاسم<input name="name" autocomplete="name" maxlength="60" value="${me.name}"></label>
      <label class="f">رقم الموبايل<input name="phone" type="tel" inputmode="tel" autocomplete="tel" dir="ltr" maxlength="20" placeholder="01012345678" value="${me.phone}"></label>
      ${mode === 'delivery' && html`
        <label class="f">المنطقة<select name="zone">${S.zones.map((z) => html`<option value="${z.id}" ${z === zone ? html`selected` : ''}>${z.name}${z.fee != null && ` (${money(z.fee)})`}</option>`)}</select></label>
        <label class="f">العنوان بالتفصيل<input name="address" autocomplete="street-address" maxlength="240" placeholder="الشارع، رقم العمارة، الدور، علامة مميزة" value="${me.address}"></label>`}
      <label class="f">ملاحظات على الطلب<input name="note" maxlength="240" autocomplete="off" value="${me.note}"></label>
    </form>
    <div class="foot">
      <div class="sum"><div><span>الأصناف</span><span class="num">${money(sum)}</span></div>
      ${mode === 'delivery' && html`<div><span>التوصيل</span><span class="num">${fee == null ? 'يتأكد من المطعم' : money(fee)}</span></div>`}
      <div class="all"><span>${fee == null ? 'الإجمالي قبل التوصيل' : 'الإجمالي، كاش عند الاستلام'}</span><span class="num">${money(sum + (fee || 0))}</span></div></div>
      <p class="err" id="cart-err" role="alert">${message || stop}</p>
      <button class="btn ${offlineShop ? 'wa' : 'main'} full" form="checkout" ${stop ? html`disabled` : ''}>${offlineShop ? 'ابعت الطلب على واتساب' : 'أكّد الطلب'}</button>
    </div>`;
  $('.in', d).scrollTop = scroll;
}

const message = (o) => [
  o.no ? `طلب رقم ${o.no} من موقع ${S.store.name}` : `طلب جديد من موقع ${S.store.name}`,
  ...o.items.map((i) => `${i.qty} × ${i.name}${i.detail ? ` (${i.detail})` : ''}${i.note ? `، ${i.note}` : ''} = ${money(i.unit * i.qty)}`),
  `الأصناف: ${money(o.subtotal)}`,
  o.mode === 'pickup' ? 'استلام من الفرع' : `توصيل: ${o.zone}${o.fee == null ? '، الرسوم تتأكد' : `، ${money(o.fee)}`}`,
  o.address && `العنوان: ${o.address}`,
  o.name && `الاسم: ${o.name}`,
  o.phone && `الموبايل: ${o.phone}`,
  o.note && `ملاحظات: ${o.note}`,
].filter(Boolean).join('\n');

function draft() {
  const zone = S.zones.find((z) => z.id === me.zone) || S.zones[0];
  const items = priced().map(({ unit, name, detail, qty, note }) => ({ unit, name, detail, qty, note }));
  return { items, subtotal: subtotal(priced()), mode, zone: zone?.name, fee: mode === 'pickup' ? 0 : zone?.fee, address: mode === 'delivery' ? me.address : '', name: me.name, phone: me.phone, note: me.note };
}

async function submit(form) {
  remember(form);
  const wrong = !me.name || me.name.trim().length < 2 ? ['name', 'اكتب اسمك.']
    : !mobile(me.phone) ? ['phone', 'رقم الموبايل مش صحيح. مثال: 01012345678']
      : mode === 'delivery' && (me.address || '').trim().length < 5 ? ['address', 'اكتب العنوان بالتفصيل عشان المندوب يوصلك.'] : null;
  for (const i of form.elements) i.removeAttribute?.('aria-invalid');
  if (wrong) {
    $('#cart-err').textContent = wrong[1];
    form.elements[wrong[0]].setAttribute('aria-invalid', 'true');
    form.elements[wrong[0]].focus();
    return;
  }
  if (offlineShop) { window.open(waLink(S.store.whatsapp, message(draft())), '_blank', 'noopener'); return; }

  const zone = S.zones.find((z) => z.id === me.zone) || S.zones[0];
  const body = { items: basket, subtotal: subtotal(priced()), mode, zone: zone?.id, name: me.name, phone: me.phone, address: me.address, note: me.note };
  // Same order sent again after a lost reply keeps the same key, so it is never cooked twice.
  const sig = JSON.stringify(body);
  let sending = store.get('sending');
  if (sending?.sig !== sig) store.set('sending', (sending = { sig, key: crypto.randomUUID() }));
  const button = $('#cart .foot .btn');
  button.disabled = true;
  button.textContent = 'بنبعت الطلب...';
  try {
    const o = await api('orders', { ...body, key: sending.key });
    mine = [{ token: o.token, no: o.no, text: o.items.map((i) => `${i.qty} × ${i.name}`).join('، ') }, ...mine.filter((x) => x.token !== o.token)].slice(0, 8);
    store.set('orders', mine);
    store.set('sending', null);
    basket = [];
    delete me.note;
    store.set('me', me);
    saveBasket();
    paintMenu();
    $('#cart').close();
    follow(o);
    if (account) loadAccount();
  } catch (e) {
    if (e.refresh || e.status === 423) await refresh(true);
    if (e.network || e.status >= 500) {
      paintCart('النت ضعيف والطلب ماوصلش. جرّب تاني، أو ابعته واتساب.');
      $('#cart .foot').insertAdjacentHTML('beforeend', html`<a class="btn wa full" target="_blank" rel="noopener" href="${waLink(S.store.whatsapp, message(draft()))}">ابعت الطلب على واتساب</a>`);
    } else paintCart(e.message);
  }
}
function remember(form) {
  for (const k of ['name', 'phone', 'zone', 'address', 'note']) if (form.elements[k]) me[k] = form.elements[k].value;
  store.set('me', me);
}

// ---------- following an order ----------
const finished = (o) => ['done', 'cancelled'].includes(o.status);
function follow(o) {
  tracked = o;
  paintOrder();
  paintLive();
  const d = $('#order');
  if (!d.open) d.showModal();
}
function paintLive() {
  const b = $('#live');
  b.hidden = !tracked || finished(tracked);
  if (!b.hidden) b.textContent = `طلبك رقم ${tracked.no} ${statusNames[tracked.status]}. دوس للمتابعة`;
}
function paintOrder() {
  const o = tracked, d = $('#order');
  const steps = o.mode === 'pickup' ? ['new', 'preparing', 'ready', 'done'] : ['new', 'preparing', 'out', 'done'];
  const names = { new: 'الطلب وصل المطعم', preparing: 'المطعم أكد وبيحضر', ready: 'جاهز، تعالى استلمه', out: 'خرج مع المندوب', done: 'اتسلم، بالهنا والشفا' };
  const at = steps.indexOf(o.status);
  const total = o.subtotal + (o.fee || 0);
  d.innerHTML = html`<div class="head"><h2 id="order-t">طلب رقم ${o.no}</h2><button class="x" data-act="close" aria-label="اقفل">×</button></div>
    <div class="in">
      ${o.status === 'cancelled' ? html`<div><p class="now">الطلب اتلغى</p><p>${o.reason}</p></div>`
    : html`<div aria-live="polite"><p class="now">${o.status === 'new' ? 'مستنيين تأكيد المطعم' : names[o.status]}</p>
        ${o.eta && !finished(o) && html`<p>متوقع يجهز حوالي <b class="num">${clock(o.eta)}</b></p>`}
        ${o.status === 'new' && html`<p>سيب الصفحة مفتوحة، هتتحدث لوحدها أول ما المطعم يأكد.</p>`}</div>
      <ol class="track">${steps.map((k, n) => html`<li class="${n <= at ? 'on' : ''}">${names[k]}</li>`)}</ol>`}
      <div>${o.items.map((i) => html`<div class="ln"><div><b>${i.qty} × ${i.name}</b><small>${i.detail}</small></div><span class="num">${money(i.unit * i.qty)}</span></div>`)}</div>
      <div class="sum">${o.mode === 'delivery' && html`<div><span>التوصيل، ${o.zone}</span><span class="num">${o.fee == null ? 'يتأكد من المطعم' : money(o.fee)}</span></div>`}
      <div class="all"><span>${o.fee == null ? 'الإجمالي قبل التوصيل' : 'الإجمالي'}</span><span class="num">${money(total)}</span></div></div>
      <p class="err" id="order-err" role="alert"></p>
    </div>
    <div class="foot"><div class="pair"><a class="btn main" data-link="call" href="tel:${S.store.phones[0]}">كلم المطعم</a><a class="btn wa" data-link="whatsapp" target="_blank" rel="noopener" href="${waLink(S.store.whatsapp, message(o))}">واتساب</a></div>
      ${o.status === 'new' && html`<button class="rm err" style="min-height:44px" data-act="cancel">إلغاء الطلب</button>`}
      ${finished(o) && html`<button class="btn line full" data-act="again">اطلب نفس الطلب تاني</button>`}</div>`;
}
async function poll() {
  if (!tracked || finished(tracked) || document.hidden) return;
  try {
    const o = await api('orders/' + tracked.token);
    if (JSON.stringify(o) === JSON.stringify(tracked)) return;
    if (o.status !== tracked.status) { toast(`طلبك ${statusNames[o.status]}`); navigator.vibrate?.(200); }
    tracked = o;
    paintLive();
    if ($('#order').open) paintOrder();
  } catch { /* next round tries again */ }
}

// ---------- account, only for customers who want one ----------
const canSignIn = () => !!S.google && !offlineShop;
// Google refuses to sign anybody in from inside other apps.
const insideApp = /FBAN|FBAV|Instagram|BytedanceWebview|musical_ly|; wv\)/.test(navigator.userAgent);

let googleReady = null;
function loadGoogle() {
  return (googleReady ||= new Promise((done, failed) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client?hl=ar';
    s.onload = done;
    s.onerror = failed;
    document.head.append(s);
  }).then(() => window.google.accounts.id.initialize({ client_id: S.google, callback: signIn })).catch((e) => { googleReady = null; throw e; }));
}
function paintMe() {
  $('#me').hidden = !canSignIn();
  $('#me').textContent = account ? 'حسابي' : 'ادخل';
}
function openAccount() {
  paintAccount();
  const d = $('#account');
  if (!d.open) d.showModal();
  if (account || insideApp) return;
  // Google draws its own button. Its file is asked for only here.
  loadGoogle().then(() => {
    const box = $('#google');
    if (box) window.google.accounts.id.renderButton(box, { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', locale: 'ar', width: Math.min(400, box.clientWidth) });
  }).catch(() => { const e = $('#account-err'); if (e) e.textContent = 'صفحة جوجل مش بتفتح دلوقتي. جرّب تاني، أو كمّل طلبك من غير حساب.'; });
}
function paintAccount(message = '') {
  const d = $('#account'), head = (title) => html`<div class="head"><h2 id="account-t">${title}</h2><button class="x" data-act="close" aria-label="اقفل">×</button></div>`;
  if (!account) {
    d.innerHTML = html`${head('ادخل بحسابك')}<div class="in">
      <p>ادخل بجوجل، واسمك ورقمك وعنوانك يتملوا لوحدهم في كل طلب، وتلاقي طلباتك اللي فاتت على أي موبايل.</p>
      ${insideApp ? html`<p class="err">جوجل مش بيسمح بالدخول من جوّه تطبيق تاني. افتح الموقع من كروم أو سفاري، أو كمّل طلبك من غير حساب.</p>` : html`<div id="google"></div>`}
      <p class="err" id="account-err" role="alert">${message}</p>
      <p class="hint">الدخول اختياري، وتقدر تطلب من غيره. بنحفظ الاسم والرقم والعنوان اللي بتكتبهم في الطلب بس. مش بنحفظ إيميلك ولا صورتك، ومش بنشوف كلمة السر.</p></div>`;
    return;
  }
  const { saved, orders } = account;
  d.innerHTML = html`${head('حسابي')}<div class="in">
    ${saved ? html`<div><p class="hint">بياناتك المحفوظة، من آخر طلب</p><p><b>${saved.name}</b><br><span class="num" dir="ltr">${localPhone(saved.phone)}</span>${saved.address && html`<br>${saved.address}`}</p></div>`
    : html`<p>دخلت بحسابك. اسمك ورقمك وعنوانك هيتحفظوا مع أول طلب تبعته.</p>`}
    ${orders.length > 0 && html`<div><p class="hint">طلباتك</p>${orders.map((o) => html`<button class="row" data-act="track" data-token="${o.token}"><span class="t"><b>طلب رقم ${o.no}، ${statusNames[o.status]}</b><span class="d">${o.items.map((i) => `${i.qty} × ${i.name}`).join('، ')}</span></span></button>`)}</div>`}
    <p class="err" id="account-err" role="alert">${message}</p></div>
    <div class="foot"><button class="btn line full" data-act="account-out">خروج من الحساب</button><button class="rm err" style="min-height:44px" data-act="account-delete">امسح حسابي</button></div>`;
}
// Details typed on this phone stay, unless the customer has just asked for the saved ones.
function fill({ name, saved }, asked) {
  const known = saved ? { ...saved, phone: localPhone(saved.phone) } : { name };
  if (!S.zones.some((z) => z.id === known.zone)) delete known.zone;
  for (const [k, v] of Object.entries(known)) if (v && (asked || !me[k])) me[k] = v;
  store.set('me', me);
}
async function signIn({ credential }) {
  try {
    account = await api('google', { credential });
  } catch (e) { $('#account-err').textContent = e.network ? 'النت ضعيف. جرّب تاني.' : e.message; return; }
  store.set('signed', 1);
  const form = $('#checkout');
  if (form) remember(form);
  fill(account, true);
  paintMe();
  if (!$('#cart').open) return paintAccount();
  $('#account').close();
  paintCart();
  toast(account.saved ? 'أهلًا بيك. بياناتك اتملت' : 'أهلًا بيك. بياناتك هتتحفظ مع الطلب ده');
}
async function loadAccount() {
  try {
    const a = await api('account');
    account = a.signed ? a : null;
    if (account) fill(account); else store.set('signed', null);
    paintMe();
    if ($('#account').open) paintAccount();
  } catch { /* ordering works without it */ }
}
// Somebody else may use this phone next, so the details leave with the customer.
async function leaveAccount(path, done) {
  try { await api('account/' + path, {}); } catch (e) { $('#account-err').textContent = e.network ? 'النت ضعيف. جرّب تاني.' : e.message; return; }
  const gone = new Set(account.orders.map((o) => o.token));
  mine = mine.filter((o) => !gone.has(o.token));
  me = {};
  account = null;
  store.set('orders', mine);
  store.set('me', me);
  store.set('signed', null);
  paintMe();
  $('#account').close();
  if ($('#cart').open) paintCart();
  toast(done);
}

// ---------- live menu ----------
async function refresh(force) {
  if (offlineShop) return;
  try {
    const next = await api('public');
    skew = next.now - Date.now();
    const changed = force || next.rev !== S.rev;
    S = next;
    store.set('menu', S);
    if (changed) { paint(); if ($('#cart').open) { remember($('#checkout') || { elements: {} }); paintCart(); } } else hello();
  } catch { /* keep showing the last menu */ }
}

const actions = {
  open: (b) => openItem(b.dataset.id),
  close: (b) => b.closest('dialog').close(),
  cart: openCart,
  account: openAccount,
  'account-out': () => leaveAccount('out', 'خرجت من الحساب'),
  'account-delete': () => { if (confirm(`نمسح حسابك وبياناتك المحفوظة؟ الطلبات اللي بعتها بتفضل عند المطعم، وبياناتك فيها بتتمسح بعد ${S.store.keepDays} يوم.`)) leaveAccount('delete', 'حسابك اتمسح'); },
  less: () => { editing.qty = Math.max(1, editing.qty - 1); paintAdd(); },
  more: () => { editing.qty = Math.min(50, editing.qty + 1); paintAdd(); },
  minus: (b) => { const l = basket[b.dataset.n]; if (--l.qty < 1) basket.splice(b.dataset.n, 1); changed(); },
  plus: (b) => { basket[b.dataset.n].qty = Math.min(50, basket[b.dataset.n].qty + 1); changed(); },
  remove: (b) => { basket.splice(b.dataset.n, 1); changed(); },
  async track(b) {
    if (b.dataset.token) {
      try { tracked = await api('orders/' + b.dataset.token); } catch { toast('الطلب ده مش متاح دلوقتي'); return; }
      $('#cart').close();
      $('#account').close();
    }
    follow(tracked);
  },
  async cancel() {
    if (!confirm('نلغي الطلب؟')) return;
    try { tracked = await api(`orders/${tracked.token}/cancel`, {}); paintOrder(); paintLive(); } catch (e) { await poll(); $('#order-err').textContent = e.message; }
  },
  again() {
    // Options are matched back by name, then priced from today's menu.
    for (const i of tracked.items) {
      const item = S.items.find((x) => x.name === i.name && x.on && !x.byo && x.price != null);
      if (item) addLine({ id: item.id, qty: i.qty, spice: i.detail.includes('حار') ? 'حار' : 'بارد', extras: item.extras ? S.extras.filter((e) => i.detail.split('زيادة: ')[1]?.split('، ').includes(e.name)).map((e) => e.id) : [], note: '' });
    }
    $('#order').close();
    paintMenu();
    openCart();
  },
};
function changed() { const f = $('#checkout'); if (f) remember(f); saveBasket(); paintCart(); paintMenu(); }

document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-link]');
  if (link && ['call', 'whatsapp', 'directions'].includes(link.dataset.link)) tap(link.dataset.link);
  const b = e.target.closest('[data-act]');
  if (b) return actions[b.dataset.act](b);
  if (e.target.tagName === 'DIALOG') e.target.close();
  const tab = e.target.closest('#tabs a');
  if (tab) { e.preventDefault(); $(tab.hash).scrollIntoView(); }
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'checkout') return submit(f);
  if (f.id === 'item-form') {
    addLine({ ...editing, note: f.elements.note.value.trim() });
    $('#item').close();
    paintMenu();
    return toast('اتضاف للسلة');
  }
  if (f.id === 'byo') {
    const item = S.items.find((i) => i.byo);
    const line = { id: item.id, qty: 1, fillings: [...pick.fillings], addon: pick.addon, spice: pick.spice, note: '' };
    const p = priceLine(line, S);
    if (p.error) return toast(p.error);
    addLine(line);
    Object.assign(pick, { fillings: [], addon: '', spice: 'بارد' });
    paintMenu();
    toast('كريبك في السلة');
  }
});
document.addEventListener('change', (e) => {
  const { name, value, checked, form } = e.target;
  if (form?.id === 'item-form') {
    if (name === 'spice') editing.spice = value;
    if (name === 'extra') editing.extras = checked ? [...editing.extras, value] : editing.extras.filter((x) => x !== value);
    paintAdd();
  } else if (form?.id === 'byo') {
    if (name === 'filling') pick.fillings = checked ? [...pick.fillings, value] : pick.fillings.filter((x) => x !== value);
    else pick[name] = value;
    paintCone();
  } else if (form?.id === 'checkout') {
    remember(form);
    if (name === 'mode') { mode = value; store.set('mode', mode); }
    if (name === 'mode' || name === 'zone') paintCart();
  }
});
$('#search').addEventListener('input', paintMenu);
document.addEventListener('input', (e) => {
  if (e.target.getAttribute('aria-invalid')) { e.target.removeAttribute('aria-invalid'); $('#cart-err').textContent = ''; }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); poll(); } });

async function start() {
  const inlined = $('#state').textContent.trim();
  if (inlined) S = JSON.parse(inlined);
  else {
    try { S = await api('public'); } catch {
      // No server: last menu seen on this phone, or the one shipped with the page.
      offlineShop = true;
      const { default: seed } = await import('./seed.js');
      S = store.get('menu') || { rev: 0, now: Date.now(), ...seed };
    }
  }
  if (!offlineShop) { skew = S.now - Date.now(); store.set('menu', S); }
  paint();
  if (store.get('signed') && canSignIn()) loadAccount();
  const wanted = /^#order=([\w-]+)$/.exec(location.hash)?.[1] || mine[0]?.token;
  if (wanted && !offlineShop) {
    try {
      const o = await api('orders/' + wanted);
      const recent = !finished(o) || cairo(o.created).day === cairo(now()).day;
      if (location.hash.startsWith('#order=')) follow(o);
      else if (recent) { tracked = o; paintLive(); }
    } catch { /* an old or erased order */ }
  }
  setInterval(hello, 20_000);
  setInterval(poll, 12_000);
  setInterval(() => { if (!document.hidden) refresh(); }, 60_000);
  if (!store.get('seen-' + cairo(now()).day)) { store.set('seen-' + cairo(now()).day, 1); tap('visit'); }
}
// The first address of this site was on GitHub Pages, which has no server.
// It sends people on to the real one.
if (location.hostname.endsWith('.github.io')) location.replace('https://heart-crepe.vercel.app/' + location.hash);
else start();
