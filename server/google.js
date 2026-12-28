// Checks the answer of Google's sign-in button: a short signed text that says
// "this is Google user X, and I made this for website Y".
const CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const read = (s) => JSON.parse(new TextDecoder().decode(bytes(s)));

// Google changes its public keys now and then, and says how long to keep them.
// An unknown key asks again, but not more than once a minute.
async function publicKey(id, kept, now, send) {
  const find = () => kept.keys?.find((k) => k.kid === id);
  const fresh = kept.until > now;
  if (!fresh || (!find() && kept.asked < now - 60_000)) {
    const res = await send(CERTS);
    if (!res.ok) throw new Error(`Google's keys answered ${res.status}`);
    const seconds = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control'))?.[1]) || 300;
    Object.assign(kept, { keys: (await res.json()).keys, asked: now, until: now + seconds * 1000 });
  }
  return find();
}

// Gives { sub, name } or null. sub is Google's own number for the person and never changes.
export async function googleUser(credential, clientId, now, kept, send) {
  const parts = String(credential).split('.');
  let head, claims, signature;
  try { [head, claims, signature] = [read(parts[0]), read(parts[1]), bytes(parts[2])]; } catch { return null; }
  if (parts.length !== 3 || head?.alg !== 'RS256' || !claims) return null;
  if (!ISSUERS.includes(claims.iss) || claims.aud !== clientId || !(claims.exp * 1000 > now)) return null;
  if (typeof claims.sub !== 'string' || !claims.sub) return null;
  const jwk = await publicKey(head.kid, kept, now, send);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, RSA, false, ['verify']);
  if (!await crypto.subtle.verify(RSA, key, signature, new TextEncoder().encode(`${parts[0]}.${parts[1]}`))) return null;
  return { sub: claims.sub, name: String(claims.name || '') };
}
