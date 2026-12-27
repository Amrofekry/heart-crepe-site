# Heart Crepe

Two sites on Vercel, sharing one Turso database:

- `/` is the customer site: menu, ordering, order tracking.
- `/owner/` is the restaurant dashboard: live orders, menu, prices, reports, settings.

## Put it online

1. Create a Vercel project from this repository. The build settings are in `vercel.json`.
2. In the project, open Storage and add a Turso database in Dublin (`aws-eu-west-1`), which is next to the server. This adds `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
3. In Settings, Environment Variables, add `SETUP_CODE` with a long random code. This is the activation code. Keep it private: it creates the owner PIN, resets it, and publishes the site.
4. Redeploy.
5. Open `/owner/`, enter the activation code and choose the owner PIN.

Vercel's free plan is for non-commercial use, so move the project to Pro before a restaurant pays for it.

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
- `SETUP_CODE=test-code node server/dev.js 8787` runs both sites on this computer with a temporary database.
- `npm run build` prepares what Vercel serves.

Without a database (on GitHub Pages, for example), the customer site still works and sends orders by WhatsApp. The dashboard does not.
