// Puts the live menu inside the customer page before it is sent, so the first
// screen needs one request, and switches search engines on only after publishing.
export const SITE = 'https://heart-crepe.vercel.app';

const inScript = (o) => JSON.stringify(o).replace(/</g, '\\u003c');

export function customerPage(page, state, origin) {
  const { store } = state;
  let out = page.replaceAll(SITE, origin).replace(/(<script type="application\/json" id="state">)(<\/script>)/, (_, a, b) => a + inScript(state) + b);
  if (store.published) {
    const ld = {
      '@context': 'https://schema.org', '@type': 'FastFoodRestaurant', name: store.name, alternateName: store.nameEn, url: origin + '/',
      image: origin + '/assets/icons/share.jpg', telephone: store.phones, hasMap: store.maps, servesCuisine: ['Crepes', 'Burgers', 'Fast food'],
      address: { '@type': 'PostalAddress', streetAddress: store.address, addressLocality: 'Giza', addressCountry: 'EG' },
      openingHoursSpecification: {
        '@type': 'OpeningHoursSpecification', dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        opens: store.hours.all ? '00:00' : store.hours.open, closes: store.hours.all ? '23:59' : store.hours.close,
      },
    };
    out = out.replace(/<meta name="robots"[^>]*>/, () => `<link rel="canonical" href="${origin}/"><script type="application/ld+json">${inScript(ld)}</script>`);
  }
  return out;
}

export const robots = (published) => (published ? 'User-agent: *\nAllow: /\nDisallow: /owner/\nDisallow: /api/\n' : 'User-agent: *\nDisallow: /\n');

// The page may talk to nobody but this site, and to Google only for its sign-in button.
const gsi = 'https://accounts.google.com/gsi/';
const policy = (google) => [
  "default-src 'self'", "img-src 'self' data: blob:", `style-src 'self' 'unsafe-inline'${google ? ` ${gsi}style` : ''}`,
  ...(google ? [`script-src 'self' ${gsi}client`, `connect-src 'self' ${gsi}`, `frame-src ${gsi}`] : []),
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "object-src 'none'",
].join('; ');

export const pageHeaders = (indexable, google) => ({
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-cache',
  'content-security-policy': policy(google),
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  ...(indexable ? {} : { 'x-robots-tag': 'noindex, nofollow' }),
});
