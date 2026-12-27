// Cloudflare entry point. One Durable Object holds the shop's database, so
// orders are handled one after another and two phones can never disagree.
import { DurableObject } from 'cloudflare:workers';
import { App } from './app.js';
import { customerPage, pageHeaders, robots } from './pages.js';

export class Shop extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.app = new App({
      sql: (q, ...p) => ctx.storage.sql.exec(q, ...p).toArray(),
      tx: (fn) => ctx.storage.transactionSync(fn),
      setupCode: env.SETUP_CODE,
      waitUntil: (p) => ctx.waitUntil(p),
    });
  }
  fetch(req) { return this.app.handle(req); }
  state() { return this.app.publicState(); }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const { pathname: path } = url;
    const shop = () => env.SHOP.get(env.SHOP.idFromName('main'), { locationHint: 'me' });
    const file = (p) => env.ASSETS.fetch(new URL(p, url));

    if (path.startsWith('/api/') || path.startsWith('/img/')) return shop().fetch(req);
    if (path === '/' || path === '/index.html') {
      const page = await (await file('/index.html')).text();
      try {
        const state = await shop().state();
        return new Response(customerPage(page, state, url.origin), { headers: pageHeaders(state.store.published) });
      } catch (e) {
        // If the database is unreachable the page still opens and orders go by WhatsApp.
        console.error(e);
        return new Response(page.replaceAll('https://amrofekry.github.io/heart-crepe-site', url.origin), { headers: pageHeaders(false) });
      }
    }
    if (path === '/robots.txt') {
      const state = await shop().state().catch(() => null);
      return new Response(robots(state?.store.published), { headers: { 'content-type': 'text/plain' } });
    }
    if (path === '/owner') return Response.redirect(url.origin + '/owner/', 301);
    if (path === '/owner/' || path === '/owner/index.html') {
      return new Response((await file('/owner/index.html')).body, { headers: pageHeaders(false) });
    }
    return env.ASSETS.fetch(req);
  },
};
