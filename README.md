# Heart Crepe

Two sites on Vercel, sharing one private data file in Vercel Blob:

- `/` is the customer site: menu, ordering, order tracking.
- `/owner/` is the restaurant dashboard: live orders, menu, prices, reports, settings.

## Put it online

1. Create a Vercel project from this repository. The build settings are in `vercel.json`.
2. In the project, open Storage and create a **private** Blob store in Dublin (`dub1`), connected to the project.
3. In Settings, Environment Variables, add `SETUP_CODE` with a long random code. This is the activation code. Keep it private: it creates the owner PIN, resets it, and publishes the site.
4. Redeploy.
5. Open `/owner/`, enter the activation code and choose the owner PIN.

## Limits and backups

- Vercel's free plan is for non-commercial use, so move the project to Pro before a restaurant pays for it.
- The free plan also stops the storage for 30 days after 2,000 saves in a month. An order costs about four saves, so that is roughly 400 orders. While the storage is stopped, customers order by WhatsApp and the dashboard does not open. Pro charges by use and has no such stop.
- The store keeps one copy a day for a week: `shop-backup-0` (Sunday) to `shop-backup-6`. Each is made at the first save after midnight UTC, which is 2 or 3 am in Cairo.
- The owner can also download a readable backup from the dashboard settings.

### Put a backup back

1. Download the readable backup from the dashboard settings. Orders made after the daily copy will not be in the dashboard any more, so this file is how you find those customers.
2. Deploy once with `node server/restore.js 1 && node build.js` as the build command (1 is Monday, 0 is Sunday). It checks the copy, keeps the current data for a week as `shop-before-restore`, and only then replaces it. With no number, it lists the files.
3. Deploy again with the normal build command, or the next deploy will restore again.

The site stays open meanwhile. The PIN goes back to the one in the copy, and new orders continue from its last order number, so a few numbers may repeat.

Do not delete `shop.db.gz` by hand: the next order would start an empty shop.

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
- `npm run build` prepares what Vercel serves. `DATA_NAME=trial npm run build` keeps the data of a test copy apart from the real shop.

Without storage, the customer site still works and sends orders by WhatsApp. The dashboard does not.

The first address, on GitHub Pages, is published from `main`. It only sends people on to https://heart-crepe.vercel.app/.
