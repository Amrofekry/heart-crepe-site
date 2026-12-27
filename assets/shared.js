// Rules used by both the server and the two pages, so a price or an
// "open now" label can never be calculated in two different ways.

export const TZ = 'Africa/Cairo';

const partsFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

export function cairo(ms) {
  const p = {};
  for (const { type, value } of partsFormat.formatToParts(ms)) p[type] = value;
  return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minutes: +p.hour * 60 + +p.minute };
}

export const clock = (ms) =>
  new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(ms);

export const dateTime = (ms) =>
  new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(ms);

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

export const hourLabel = (hhmm) => {
  const total = toMinutes(hhmm);
  const h = Math.floor(total / 60), m = total % 60;
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'ص' : 'م'}`;
};

// Works for shops that close after midnight: 12:00 to 02:00 is open at 01:30.
export function isOpen(hours, ms) {
  if (hours.all) return true;
  const now = cairo(ms).minutes;
  const from = toMinutes(hours.open), to = toMinutes(hours.close);
  if (from === to) return true;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

export const money = (piasters) => {
  const pounds = piasters / 100;
  return `${Number.isInteger(pounds) ? pounds : pounds.toFixed(2)} ج`;
};

const digitMap = { '٠': 0, '١': 1, '٢': 2, '٣': 3, '٤': 4, '٥': 5, '٦': 6, '٧': 7, '٨': 8, '٩': 9, '۰': 0, '۱': 1, '۲': 2, '۳': 3, '۴': 4, '۵': 5, '۶': 6, '۷': 7, '۸': 8, '۹': 9 };
export const latinDigits = (s) => String(s ?? '').replace(/[٠-٩۰-۹]/g, (d) => digitMap[d]);

// Returns +201XXXXXXXXX for an Egyptian mobile, or null.
export function mobile(raw) {
  let d = latinDigits(raw).replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  if (/^01[0125]\d{8}$/.test(d)) d = '2' + d;
  return /^201[0125]\d{8}$/.test(d) ? '+' + d : null;
}

export const localPhone = (p) => String(p || '').replace(/^\+20/, '0');
export const waLink = (phone, text) =>
  `https://wa.me/${String(phone).replace(/\D/g, '')}${text ? `?text=${encodeURIComponent(text)}` : ''}`;

// Checks one basket line against the live menu and prices it.
// Returns { error } or { unit, name, detail }.
export function priceLine(line, menu) {
  const item = menu.items.find((i) => i.id === line.id);
  if (!item || item.hidden) return { error: 'صنف في طلبك مبقاش موجود في المنيو' };
  if (!item.on) return { error: `«${item.name}» خلص دلوقتي`, id: item.id };
  if (item.price == null) return { error: `سعر «${item.name}» لسه متأكدش`, id: item.id };

  const detail = [];
  let unit = item.price;
  if (item.byo) {
    const { count, fillings, extras } = menu.byo;
    const chosen = [...new Set(Array.isArray(line.fillings) ? line.fillings : [])];
    const ok = (list, name) => list.some((x) => x.name === name && x.on);
    if (chosen.length !== count || !chosen.every((n) => ok(fillings, n))) return { error: `اختار ${count} حشوات متاحة للكريب الاختياري`, id: item.id };
    if (!ok(extras, line.addon)) return { error: 'اختار إضافة متاحة للكريب الاختياري', id: item.id };
    detail.push(`حشو: ${chosen.join(' + ')}`, `إضافة: ${line.addon}`);
  }
  if (item.spice) detail.push(line.spice === 'حار' ? 'حار' : 'بارد');
  if (item.extras) {
    const picked = [];
    for (const id of new Set(Array.isArray(line.extras) ? line.extras : [])) {
      const extra = menu.extras.find((e) => e.id === id);
      if (!extra || !extra.on) return { error: 'إضافة من اللي اخترتها خلصت', id: item.id };
      unit += extra.price;
      picked.push(extra.name);
    }
    if (picked.length) detail.push(`زيادة: ${picked.join('، ')}`);
  }
  return { unit, name: item.name, detail: detail.join(' | ') };
}

// html`...` escapes every value, so text typed by a customer can never run as code.
class Safe {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const render = (v) =>
  v instanceof Safe ? v.s
    : Array.isArray(v) ? v.map(render).join('')
      : v == null || v === false || v === true ? ''
        : String(v).replace(/[&<>"']/g, (c) => escapes[c]);
export const html = (strings, ...values) =>
  new Safe(strings.reduce((out, s, i) => out + render(values[i - 1]) + s));

export const statusNames = {
  new: 'في انتظار التأكيد', preparing: 'بيتحضر', ready: 'جاهز للاستلام', out: 'في الطريق', done: 'اتسلم', cancelled: 'اتلغى',
};
