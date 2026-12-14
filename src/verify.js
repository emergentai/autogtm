// Email verification: checks an address will be accepted before autogtm writes to it.
// Bounces are what burn sending domains, so every guessed address must pass this.
// Providers are small adapters over a JSON HTTP API; add one by adding an entry to PROVIDERS.

/** @typedef {'valid'|'invalid'|'catch_all'|'unknown'} Verdict */

const PROVIDERS = {
  // https://www.reoon.com/articles/api-documentation-of-reoon-email-verifier/ (power mode checks the mailbox).
  reoon: {
    url: (email, key) => `https://emailverifier.reoon.com/api/v1/verify?email=${encodeURIComponent(email)}&key=${encodeURIComponent(key)}&mode=power`,
    verdict: (j) => {
      if (!j.status) throw new Error(`Reoon: ${j.reason || j.message || 'no status'}`);
      return { safe: 'valid', valid: 'valid', catch_all: 'catch_all', invalid: 'invalid', disabled: 'invalid', disposable: 'invalid', spamtrap: 'invalid', inbox_full: 'invalid' }[j.status] || 'unknown';
    },
  },
  // https://developer.millionverifier.com — results: ok, catch_all, unknown, error, disposable, invalid.
  millionverifier: {
    url: (email, key) => `https://api.millionverifier.com/api/v3/?api=${encodeURIComponent(key)}&email=${encodeURIComponent(email)}&timeout=20`,
    verdict: (j) => {
      if (j.error) throw new Error(`MillionVerifier: ${j.error}`);
      return { ok: 'valid', catch_all: 'catch_all', invalid: 'invalid', disposable: 'invalid' }[j.result] || 'unknown';
    },
  },
};

/**
 * @param {{ provider?: string, key?: string, fetchImpl?: typeof fetch }} opts
 * @returns {{ provider: string, verify: (email: string) => Promise<Verdict> } | null}
 */
export function createVerifier({ provider, key, fetchImpl = fetch } = {}) {
  if (!provider || provider === 'none') return null;
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown AUTOGTM_VERIFIER ${provider}. Supported: ${Object.keys(PROVIDERS).join(', ')}`);
  if (!key) throw new Error(`AUTOGTM_VERIFIER=${provider} needs AUTOGTM_VERIFIER_KEY`);
  return {
    provider,
    async verify(email) {
      const res = await fetchImpl(p.url(email, key), { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`${provider} returned HTTP ${res.status}`);
      return p.verdict(await res.json());
    },
  };
}

// ---------------------------------------------------------------- finders
// A finder looks up a person's work address from name and domain, from the provider's own data
// and SMTP checks. Used when the address isn't published anywhere Claude could find it.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FINDERS = {
  // https://api-doc.icypeas.com: start a search, then read it until it's done (at least 3 s apart).
  icypeas: (key, fetchImpl, { pollMs = 3000, maxPolls = 20 } = {}) => async ({ first, last, domain }) => {
    const call = async (path, body) => {
      const res = await fetchImpl(`https://app.icypeas.com/api/${path}`, {
        method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Icypeas: ${j.message || `HTTP ${res.status}`}`);
      if (j.success === false) throw new Error(`Icypeas: ${(j.validationErrors || []).map((e) => `${e.field} ${e.message}`).join(', ') || 'request rejected'}`);
      return j;
    };
    const started = await call('email-search', { firstname: first || '', lastname: last || '', domainOrCompany: domain });
    for (let i = 0; i < maxPolls; i++) {
      await sleep(pollMs);
      const item = (await call('bulk-single-searchs/read', { id: started.item._id })).items?.[0];
      if (!item || ['NONE', 'SCHEDULED', 'IN_PROGRESS'].includes(item.status)) continue;
      if (item.status === 'INSUFFICIENT_FUNDS') throw new Error('Icypeas: out of credits');
      const hit = (item.results?.emails || []).find((e) => ['ultra_sure', 'very_sure', 'probable'].includes(e.certainty));
      if (!hit) return null;
      return { email: String(hit.email).toLowerCase(), check: hit.certainty === 'probable' ? 'catch_all' : 'valid' };
    }
    throw new Error('Icypeas: search did not finish in time');
  },
};

/** @returns {((p: { first: string, last: string, domain: string }) => Promise<{ email: string, check: Verdict } | null>) | null} */
export function createFinder({ provider, key, fetchImpl = fetch, ...opts } = {}) {
  if (!provider || provider === 'none') return null;
  const make = FINDERS[provider];
  if (!make) throw new Error(`Unknown AUTOGTM_FINDER ${provider}. Supported: ${Object.keys(FINDERS).join(', ')}`);
  if (!key) throw new Error(`AUTOGTM_FINDER=${provider} needs AUTOGTM_FINDER_KEY`);
  const find = make(key, fetchImpl, opts);
  find.provider = provider;
  return find;
}

const clean = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');

/** Common work address shapes, most likely first. */
export function emailPatterns(first, last, domain) {
  const f = clean(first), l = clean(last);
  if (!f || !domain) return [];
  if (!l) return [`${f}@${domain}`];
  return [...new Set([`${f}.${l}`, f, `${f[0]}${l}`, `${f}${l}`, `${f}${l[0]}`, `${f[0]}.${l}`])].map((x) => `${x}@${domain}`);
}

/**
 * Finds a deliverable address for a person. A published address is verified as is; otherwise the
 * finder (if any) is asked, and failing that the common patterns are tried in order until one verifies. A catch-all domain accepts every address,
 * so no pattern can be confirmed there: the first pattern is returned with check 'catch_all' and the
 * caller decides whether that is good enough.
 * @returns {Promise<{ email: string, check: Verdict | '' } | null>}
 */
export async function resolveEmail(verifier, { email, first, last, domain, maxTries = 4, finder = null }) {
  if (email) {
    const v = await verifier.verify(email);
    if (v !== 'invalid') return { email, check: v, source: 'found' };
  }
  if (finder) {
    const hit = await finder({ first, last, domain });
    if (hit && hit.email.endsWith('@' + domain)) {
      // Re-check with the verifier: the finder's data can be stale.
      const v = await verifier.verify(hit.email);
      if (v === 'valid') return { email: hit.email, check: 'valid', source: finder.provider };
      if (v !== 'invalid') return { email: hit.email, check: hit.check === 'valid' ? 'valid' : v, source: finder.provider };
    }
    if (hit !== undefined) return null; // the finder looked and found nothing deliverable; guessing won't do better
  }
  for (const candidate of emailPatterns(first, last, domain).slice(0, maxTries)) {
    if (candidate === email) continue;
    const v = await verifier.verify(candidate);
    if (v === 'valid') return { email: candidate, check: 'valid', source: 'guessed' };
    if (v === 'catch_all' || v === 'unknown') return { email: candidate, check: v, source: 'guessed' }; // every other pattern would say the same
  }
  return null;
}
