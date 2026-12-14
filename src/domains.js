// Checks that a sending domain is set up the way Gmail and Outlook require before cold email goes out:
// MX, one SPF record, a DKIM key (2048-bit recommended) and a DMARC policy.
import dns from 'node:dns/promises';

const DKIM_SELECTORS = ['google', 'selector1', 'selector2', 'default', 'sig1'];

async function txt(resolver, name) {
  try { return (await resolver.resolveTxt(name)).map((parts) => parts.join('')); } catch { return []; }
}

/**
 * @param {string} domain
 * @param {{ resolver?: any }} [opts]
 * @returns {Promise<{ domain: string, ok: boolean, checks: { name: string, ok: boolean, detail: string }[] }>}
 */
export async function checkDomain(domain, { resolver = dns } = {}) {
  domain = String(domain || '').toLowerCase().trim();
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  let mx = [];
  try { mx = await resolver.resolveMx(domain); } catch { /* none */ }
  add('MX', mx.length > 0, mx.length ? mx.map((r) => r.exchange).join(', ') : 'No MX records: replies and bounces cannot reach you.');

  const spf = (await txt(resolver, domain)).filter((r) => /^v=spf1\b/i.test(r));
  if (!spf.length) add('SPF', false, 'No SPF record. Add TXT @ "v=spf1 include:_spf.google.com ~all" (Google) or include:spf.protection.outlook.com (Microsoft).');
  else if (spf.length > 1) add('SPF', false, `${spf.length} SPF records: there must be exactly one. Merge them.`);
  else if (/[+?]all\b/i.test(spf[0])) add('SPF', false, `"${spf[0]}" allows anyone to send as you. End it with ~all or -all.`);
  else add('SPF', true, spf[0]);

  let dkim = null;
  for (const sel of DKIM_SELECTORS) {
    const rec = (await txt(resolver, `${sel}._domainkey.${domain}`)).find((r) => /p=/.test(r));
    if (rec) { dkim = { sel, rec }; break; }
  }
  if (!dkim) add('DKIM', false, 'No DKIM key found (tried selectors google, selector1, selector2, default, sig1). Generate one in your email admin console and publish it.');
  else {
    const key = (dkim.rec.match(/p=([^;\s]*)/) || [])[1] || '';
    // A 2048-bit RSA public key is about 392 base64 characters; 1024-bit is about 216.
    if (!key) add('DKIM', false, `${dkim.sel}._domainkey has an empty key (revoked).`);
    else add('DKIM', true, `${dkim.sel}._domainkey, ${key.length > 300 ? '2048' : '1024'}-bit${key.length > 300 ? '' : ' (2048 recommended)'}`);
  }

  const dmarc = (await txt(resolver, `_dmarc.${domain}`)).find((r) => /^v=DMARC1/i.test(r));
  if (!dmarc) add('DMARC', false, `No DMARC record. Add TXT _dmarc "v=DMARC1; p=none; rua=mailto:dmarc@${domain}".`);
  else add('DMARC', true, dmarc);

  return { domain, ok: checks.every((c) => c.ok), checks };
}

/** The distinct domains of the sending inboxes. */
export const inboxDomains = (inboxes) => [...new Set(inboxes.map((i) => i.email.split('@')[1].toLowerCase()))];
