// Answers everything that is not a plain file: the customer page with the live
// menu inside it, robots.txt, the API and uploaded photos.
import { SITE, customerPage, pageHeaders, robots } from './pages.js';

export async function site(app, page, req) {
  const { origin, pathname: path } = new URL(req.url);
  // Without a database the pages still open, and orders go by WhatsApp.
  if (path.startsWith('/api/') || path.startsWith('/img/')) return app ? app.handle(req) : new Response('', { status: 503 });
  const state = app && (await app.publicState().catch((e) => { console.error(e); return null; }));
  const published = !!state?.store.published;
  if (path === '/robots.txt') return new Response(robots(published), { headers: { 'content-type': 'text/plain' } });
  if (path !== '/' && path !== '/index.html') return new Response('', { status: 404 });
  return new Response(state ? customerPage(page, state, origin) : page.replaceAll(SITE, origin), { headers: pageHeaders(published, state?.google) });
}

// Connects a Node request to a function that takes a Request and gives a Response.
export async function viaNode(rq, rs, origin, answer) {
  const chunks = [];
  for await (const c of rq) chunks.push(c);
  const headers = Object.entries(rq.headers).filter(([k]) => !k.startsWith(':')).map(([k, v]) => [k, String(v)]);
  const res = await answer(new Request(new URL(rq.url, origin), { method: rq.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
  rs.writeHead(res.status, Object.fromEntries(res.headers));
  rs.end(rq.method === 'HEAD' ? undefined : Buffer.from(await res.arrayBuffer()));
}
