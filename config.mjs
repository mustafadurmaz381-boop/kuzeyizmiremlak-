export const DISTRICTS = Object.freeze(['aliaga','dikili','foca','menemen']);
// Only operator-approved, public sources. No profiles, phone numbers, contacts or private feeds.
// Replace this empty array only after source authorization and a response-fixture check.
export const SOURCES = Object.freeze([]);
export const POLICIES = Object.freeze({
  jina: { max: 24 }, scrapingant: { max: 12 }, firecrawl: { max: 8 }, zenrows: { max: 4 },
});
export const MAX_ATTEMPTS = 2;
export const MAX_ROWS = 30;
export const TTL = 6 * 60 * 60 * 1000;
const SLUG = /^[a-z][a-z0-9_-]{0,39}$/;
const HOST = /^(?![\d.]+$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
export function publicUrl(input, allowed) {
  try {
    const u = new URL(input);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !HOST.test(u.hostname) ||
        /\.(?:local|internal|localhost|example|invalid|test)$/.test(u.hostname) || !allowed?.includes(u.hostname) ||
        ['sahibinden.com','www.sahibinden.com'].includes(u.hostname) || u.hostname.endsWith('.sahibinden.com')) return null;
    return u;
  } catch { return null; }
}
export function validFeed(f) {
  return f && f.enabled === true && SLUG.test(f.id) && SLUG.test(f.source) &&
    DISTRICTS.includes(f.district) && ['sale','rent'].includes(f.deal) &&
    Array.isArray(f.hosts) && f.hosts.length > 0 && f.hosts.length <= 8 &&
    Array.isArray(f.providers) && f.providers.length > 0 && f.providers.length <= 4 &&
    f.providers.every(x => Object.hasOwn(POLICIES,x)) && ['json','jsonld'].includes(f.format) &&
    publicUrl(f.url,f.hosts);
}
