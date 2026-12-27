# Heart Crepe

Two sites on one Cloudflare Worker, sharing one database:

- `/` is the customer site: menu, ordering, order tracking.
- `/owner/` is the restaurant dashboard: live orders, menu, prices, reports, settings.

## Put it online

1. `npm install`
2. `npx wrangler login`
3. `npx wrangler deploy`
4. `npx wrangler secret put SETUP_CODE` and type a long random code. This is the activation code. Keep it private: it creates the owner PIN, resets it, and publishes the site.
5. Open `/owner/`, enter the activation code and choose the owner PIN.

The site opens as a proposal: it shows «نسخة مقترحة، غير منشورة» and is hidden from search engines.

## Before you publish it for the restaurant

Do these with the owner. Nobody else can confirm them.

- Every price. They were copied from old menu photos. 20 were not readable and are marked «مش واضح»; 7 of those have no price, so customers cannot order them.
- The delivery fee for each area. While a fee is empty, the restaurant types it when accepting the order.
- Opening hours, phones, address and map link.
- Real photos of the restaurant's own food. The current ones are illustrations and are labelled «صورة توضيحية».

Then publish from الإعدادات ← نشر الموقع. Publishing is refused while any price is unconfirmed.

## Daily use (للمطعم)

- سيب صفحة الطلبات مفتوحة على موبايل أو تابلت، ودوس مرة على الشاشة عشان الصوت يشتغل.
- طلب جديد هيرن لحد ما تأكده أو تلغيه.
- صنف خلص؟ اقفله من المنيو والعميل مش هيقدر يطلبه.
- ضغط كبير؟ دوس «بنستقبل طلبات» فوق ووقّف الطلبات شوية.
- نزّل نسخة احتياطية من الإعدادات كل أسبوع.

## Customer data

Orders hold names, phones and addresses. They are visible only after login, and are erased after 90 days by default (الإعدادات ← بيانات العملاء). Downloaded backups contain them too, so store those safely.

## Development

- `npm test` runs the server tests.
- `SETUP_CODE=test-code node server/dev.js 8787` runs both sites locally without Cloudflare.
- `npx wrangler dev --var SETUP_CODE:test-code` runs them on Cloudflare's local runtime.

If the pages are served without the Worker (GitHub Pages, for example), the customer site still works and sends orders by WhatsApp. The dashboard does not.
