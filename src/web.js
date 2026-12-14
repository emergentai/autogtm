// Small, dependency-free helpers for reading a company's website and checking email domains.
import dns from 'node:dns/promises';

export function normalizeUrl(u) {
  let s = String(u || '').trim();
  if (!s) throw new Error('A website is required');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^https?:\/\//i.test(s)) throw new Error('Only http and https websites');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const url = new URL(s);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https websites');
  return url;
}

export function domainFromUrl(u) {
  try { return normalizeUrl(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

/** Turns HTML into readable text: drops scripts, styles and tags, keeps the title and meta description. */
export function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const desc = (html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) || [])[1] || '';
  const body = html
    .replace(/<(head|title|script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article|header|footer)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return [title && `Title: ${title.trim()}`, desc && `Description: ${desc.trim()}`, body].filter(Boolean).join('\n');
}

const PRIVATE_V4 = /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const isPrivateIp = (ip) => PRIVATE_V4.test(ip) || /^(::1?$|f[cd]|fe80|::ffff:(0|10|127|169\.254|192\.168)\.)/i.test(ip);

/** Refuses hosts that are, or resolve to, private addresses, so the server can't be pointed at its own network. */
async function assertPublic(hostname, lookup) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || isPrivateIp(host)) throw new Error('That website address is not public');
  let addrs;
  try { addrs = await lookup(host, { all: true }); } catch { throw new Error(`Couldn't find the website ${host}`); }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('That website address is not public');
}

/** Reads up to a few pages of a site (home, about, pricing) as text, following at most 3 redirects. */
export async function fetchSite(url, { fetchImpl = fetch, lookup = dns.lookup, maxChars = 24000, timeoutMs = 10000 } = {}) {
  const base = normalizeUrl(url);
  await assertPublic(base.hostname, lookup);
  const get = async (target) => {
    let u = target;
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetchImpl(u, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'autogtm (+https://github.com/emergentai/autogtm)', accept: 'text/html' } });
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        u = new URL(loc, u);
        if (!['http:', 'https:'].includes(u.protocol)) return null;
        await assertPublic(u.hostname, lookup);
        continue;
      }
      return res;
    }
    return null;
  };
  const parts = [];
  for (const p of ['/', '/about', '/pricing']) {
    try {
      const res = await get(new URL(p, base));
      if (!res || !res.ok || !/html/i.test(res.headers.get('content-type') || '')) continue;
      const text = htmlToText(await res.text());
      if (text.length > 80) parts.push(`--- ${p}\n${text.slice(0, 12000)}`);
    } catch { /* a missing page is fine */ }
    if (parts.join('\n').length >= maxChars) break;
  }
  return parts.join('\n\n').slice(0, maxChars);
}

/** True when the domain can receive email (has MX records, or an A record as the fallback). */
export async function acceptsMail(domain, { resolver = dns } = {}) {
  if (!domain) return false;
  try {
    const mx = await resolver.resolveMx(domain);
    if (mx.length) return !mx.every((r) => r.exchange === '' || r.exchange === '.'); // null MX = "no mail here"
  } catch { /* fall through */ }
  try { return (await resolver.resolve4(domain)).length > 0; } catch { return false; }
}

const clean = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');

/** The most common work address shape, first.last@, or first@ when there is no last name. */
export function guessEmail(first, last, domain) {
  const f = clean(first), l = clean(last);
  if (!f || !domain) return null;
  return l ? `${f}.${l}@${domain}` : `${f}@${domain}`;
}

export const EMAIL_RE = /^[^\s@<>()",;:]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
