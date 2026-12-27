// Web Push without a message body: it only wakes the owner's phone.
// The order itself is read by the page after login, so no customer
// details ever pass through Google's or Apple's push servers.
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function pushKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { pub: b64(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

export function pushHostAllowed(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && String(endpoint).length < 1000 &&
      (u.hostname === 'fcm.googleapis.com' || /\.(push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/.test(u.hostname));
  } catch { return false; }
}

export async function sendPush(endpoint, keys, now, send) {
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => b64(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 43_200, sub: 'https://workers.dev' })}`;
  const signature = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)));
  return send(endpoint, { method: 'POST', headers: { authorization: `vapid t=${unsigned}.${signature}, k=${keys.pub}`, ttl: '600', urgency: 'high' } });
}
