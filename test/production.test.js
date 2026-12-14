// Verification, the email finder, CASL, domain checks, autopilot and schema migration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup, readyCampaign, LEADS, DAY, HOUR, MIN } from './helpers.js';
import { createVerifier, createFinder, resolveEmail, emailPatterns } from '../src/verify.js';
import { checkDomain } from '../src/domains.js';
import { Store } from '../src/store.js';

/** A verifier that answers from a map of email -> verdict (default: invalid), recording what it was asked. */
function fakeVerifier(verdicts = {}, { domainDefault = {} } = {}) {
  const asked = [];
  return { provider: 'fake', asked, async verify(e) { asked.push(e); return verdicts[e] || domainDefault[e.split('@')[1]] || 'invalid'; } };
}
function fakeFinder(answers = {}) {
  const asked = [];
  const f = async ({ first, last, domain }) => { asked.push(`${first} ${last}@${domain}`); return answers[domain] ?? null; };
  f.provider = 'icypeas'; f.asked = asked;
  return f;
}
const lead = (o) => ({ company: 'Co', domain: 'co.com', first_name: 'Sam', last_name: 'Lee', title: 'CEO', email: '', email_source_url: '', country: 'US', linkedin_url: '', fit: 'x', hook: 'Hiring two AP clerks', source_url: 'https://co.com/jobs', ...o });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('email patterns, most common first', () => {
  assert.deepEqual(emailPatterns('Ana', 'Núñez', 'g.dev').slice(0, 4), ['ana.nunez@g.dev', 'ana@g.dev', 'anunez@g.dev', 'ananunez@g.dev']);
  assert.deepEqual(emailPatterns('Bo', '', 'x.io'), ['bo@x.io']);
});

test('resolveEmail verifies a published address, then the finder, then patterns', async () => {
  const v = fakeVerifier({ 'sam@co.com': 'valid', 's.lee@co.com': 'valid', 'slee@co.com': 'valid' });
  assert.deepEqual(await resolveEmail(v, { email: 'sam@co.com', first: 'Sam', last: 'Lee', domain: 'co.com' }), { email: 'sam@co.com', check: 'valid', source: 'found' });
  // finder hit, re-verified
  const f = fakeFinder({ 'co.com': { email: 's.lee@co.com', check: 'valid' } });
  assert.deepEqual(await resolveEmail(v, { first: 'Sam', last: 'Lee', domain: 'co.com', finder: f }), { email: 's.lee@co.com', check: 'valid', source: 'icypeas' });
  // finder found nothing: no guessing after it
  assert.equal(await resolveEmail(v, { first: 'Sam', last: 'Lee', domain: 'co.com', finder: fakeFinder() }), null);
  // patterns: first.last invalid, sam@ valid
  assert.deepEqual(await resolveEmail(v, { first: 'Sam', last: 'Lee', domain: 'co.com' }), { email: 'sam@co.com', check: 'valid', source: 'guessed' });
  // catch-all domain: one check, then stop
  const ca = fakeVerifier({}, { domainDefault: { 'any.com': 'catch_all' } });
  assert.deepEqual(await resolveEmail(ca, { first: 'Sam', last: 'Lee', domain: 'any.com' }), { email: 'sam.lee@any.com', check: 'catch_all', source: 'guessed' });
  assert.equal(ca.asked.length, 1);
});

test('Reoon and MillionVerifier responses map to verdicts', async () => {
  const urls = [];
  const reoon = createVerifier({ provider: 'reoon', key: 'k', fetchImpl: async (u) => { urls.push(u); return json({ status: u.includes('bad') ? 'invalid' : u.includes('all') ? 'catch_all' : 'safe' }); } });
  assert.equal(await reoon.verify('ok@x.com'), 'valid');
  assert.equal(await reoon.verify('bad@x.com'), 'invalid');
  assert.equal(await reoon.verify('all@x.com'), 'catch_all');
  assert.match(urls[0], /emailverifier\.reoon\.com\/api\/v1\/verify\?email=ok%40x\.com&key=k&mode=power/);
  const mv = createVerifier({ provider: 'millionverifier', key: 'k', fetchImpl: async () => json({ result: 'ok' }) });
  assert.equal(await mv.verify('a@b.com'), 'valid');
  await assert.rejects(createVerifier({ provider: 'reoon', key: 'k', fetchImpl: async () => json({}, 500) }).verify('a@b.com'), /HTTP 500/);
  assert.throws(() => createVerifier({ provider: 'nope', key: 'k' }), /Unknown AUTOGTM_VERIFIER/);
  assert.throws(() => createVerifier({ provider: 'reoon' }), /needs AUTOGTM_VERIFIER_KEY/);
  assert.equal(createVerifier({}), null);
});

test('the Icypeas finder starts a search and reads it until done', async () => {
  const calls = [];
  let reads = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    if (url.endsWith('/email-search')) return json({ success: true, item: { _id: 'abc', status: 'NONE' } });
    reads++;
    return json({ success: true, items: [reads < 2 ? { status: 'IN_PROGRESS' } : { status: 'DEBITED', results: { emails: [{ email: 'Sam.Lee@co.com', certainty: 'very_sure' }] } }] });
  };
  const find = createFinder({ provider: 'icypeas', key: 'KEY', fetchImpl, pollMs: 1 });
  assert.deepEqual(await find({ first: 'Sam', last: 'Lee', domain: 'co.com' }), { email: 'sam.lee@co.com', check: 'valid' });
  assert.deepEqual(calls[0].body, { firstname: 'Sam', lastname: 'Lee', domainOrCompany: 'co.com' });
  assert.equal(calls[0].auth, 'KEY', 'raw key, no Bearer');
  assert.deepEqual(calls[1].body, { id: 'abc' });
  const none = createFinder({ provider: 'icypeas', key: 'K', pollMs: 1, fetchImpl: async (u) => (u.endsWith('/email-search') ? json({ success: true, item: { _id: 'x' } }) : json({ success: true, items: [{ status: 'NOT_FOUND', results: { emails: [] } }] })) });
  assert.equal(await none({ first: 'A', last: 'B', domain: 'c.com' }), null);
  const broke = createFinder({ provider: 'icypeas', key: 'K', pollMs: 1, fetchImpl: async (u) => (u.endsWith('/email-search') ? json({ success: true, item: { _id: 'x' } }) : json({ success: true, items: [{ status: 'INSUFFICIENT_FUNDS' }] })) });
  await assert.rejects(broke({ first: 'A', last: 'B', domain: 'c.com' }), /out of credits/);
});

test('with a verifier, findLeads keeps only deliverable addresses and records how each was found', async () => {
  const verifier = fakeVerifier({ 'pub@a.com': 'valid', 'sam.lee@b.com': 'valid' }, { domainDefault: { 'c.com': 'catch_all', 'd.com': 'catch_all' } });
  const ctx = setup({ llm: { leads: [
    lead({ company: 'A', domain: 'a.com', email: 'pub@a.com', email_source_url: 'https://a.com/team' }),
    lead({ company: 'B', domain: 'b.com' }), // pattern verifies
    lead({ company: 'C', domain: 'c.com' }), // catch-all guess: dropped
    lead({ company: 'D', domain: 'd.com', email: 'sam@d.com', email_source_url: 'https://d.com/about' }), // published at catch-all: kept
  ] } });
  ctx.agent = (await import('../src/agent.js')).createAgent({ ...ctx, verifier, resolver: (await import('./helpers.js')).fakeResolver });
  const c = ctx.store.createCampaign({ name: 'x', segment: 'y' });
  const { added } = await runFind(ctx, c.id);
  const by = Object.fromEntries(added.map((l) => [l.company, l]));
  assert.equal(by.A.email, 'pub@a.com'); assert.equal(by.A.email_check, 'valid'); assert.equal(by.A.email_source, 'found');
  assert.ok(by.A.sources.includes('https://a.com/team'), 'keeps the page the address was published on');
  assert.equal(by.B.email, 'sam.lee@b.com'); assert.equal(by.B.email_source, 'guessed');
  assert.equal(by.C.email, null); assert.equal(by.C.status, 'no_email');
  assert.equal(by.D.email, 'sam@d.com'); assert.equal(by.D.email_check, 'catch_all');
});

async function runFind(ctx, cid) {
  if (!ctx.store.profile().summary) ctx.store.setProfile({ company_name: 'Acme', summary: 'We build agents', domain: 'acme.test' });
  return ctx.agent.findLeads(cid, 10);
}

test('CASL: Canadians are only emailed at addresses they published, never found or guessed ones', async () => {
  const verifier = fakeVerifier({ 'pub@ca1.ca': 'valid', 'sam.lee@ca2.ca': 'valid', 'sam.lee@ca3.com': 'valid', 'sam.lee@us1.com': 'valid' });
  const finder = fakeFinder({ 'ca3.com': { email: 'sam.lee@ca3.com', check: 'valid' }, 'us1.com': { email: 'sam.lee@us1.com', check: 'valid' } });
  const { createAgent } = await import('../src/agent.js');
  const { fakeResolver } = await import('./helpers.js');
  const ctx = setup({ llm: { leads: [
    lead({ company: 'CA1', domain: 'ca1.ca', country: 'CA', email: 'pub@ca1.ca', email_source_url: 'https://ca1.ca/team' }),
    lead({ company: 'CA2', domain: 'ca2.ca', country: '' }), // .ca domain counts as Canadian
    lead({ company: 'CA3', domain: 'ca3.com', country: 'CA' }),
    lead({ company: 'CA4', domain: 'ca4.com', country: 'CA', email: 'sam@ca4.com', email_source_url: '' }), // no source page
    lead({ company: 'US1', domain: 'us1.com', country: 'US' }),
  ] } });
  ctx.agent = createAgent({ ...ctx, verifier, finder, resolver: fakeResolver });
  const c = ctx.store.createCampaign({ name: 'x', segment: 'y' });
  const { added } = await runFind(ctx, c.id);
  const by = Object.fromEntries(added.map((l) => [l.company, l]));
  assert.equal(by.CA1.email, 'pub@ca1.ca');
  assert.equal(by.CA1.country, 'CA');
  assert.equal(by.CA2.email, null);
  assert.equal(by.CA3.email, null);
  assert.equal(by.CA4.email, null);
  assert.equal(by.US1.email, 'sam.lee@us1.com'); assert.equal(by.US1.email_source, 'icypeas');
  assert.deepEqual(finder.asked, ['Sam Lee@us1.com'], 'the finder is never asked about Canadians');
  // and without a verifier, guessing skips Canadians too
  const ctx2 = setup({ llm: { leads: [lead({ company: 'CA5', domain: 'ca5.ca', country: 'CA' }), lead({ company: 'US2', domain: 'us2.com' })] } });
  const c2 = ctx2.store.createCampaign({ name: 'x', segment: 'y' });
  const r2 = await runFind(ctx2, c2.id);
  assert.equal(r2.added.find((l) => l.company === 'CA5').email, null);
  assert.equal(r2.added.find((l) => l.company === 'US2').email, 'sam.lee@us2.com');
});

test('the footer names the business, its website and postal address', async () => {
  const ctx = setup();
  await readyCampaign(ctx);
  const c = ctx.store.campaigns()[0];
  ctx.agent.launch(c.id);
  await ctx.agent.sendDue();
  const text = ctx.mailer.sent[0].text;
  assert.match(text, /--\n.*acme\.test/);
});

test('domain check: all good, and each missing piece explained', async () => {
  const good = {
    resolveMx: async () => [{ exchange: 'smtp.google.com', priority: 1 }],
    resolveTxt: async (n) => ({
      'out.test': [['v=spf1 include:_spf.google.com ~all'], ['google-site-verification=x']],
      'google._domainkey.out.test': [['v=DKIM1; k=rsa; p=', 'M'.repeat(392)]],
      '_dmarc.out.test': [['v=DMARC1; p=none']],
    })[n] || (() => { throw new Error('ENODATA'); })(),
  };
  const r = await checkDomain('out.test', { resolver: good });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.checks.find((c) => c.name === 'DKIM').detail, /2048-bit/);
  const bad = { resolveMx: async () => { throw new Error('x'); }, resolveTxt: async (n) => (n === 'bad.test' ? [['v=spf1 +all'], ['v=spf1 -all']] : (() => { throw new Error('ENODATA'); })()) };
  const r2 = await checkDomain('bad.test', { resolver: bad });
  assert.equal(r2.ok, false);
  assert.deepEqual(r2.checks.map((c) => [c.name, c.ok]), [['MX', false], ['SPF', false], ['DKIM', false], ['DMARC', false]]);
  assert.match(r2.checks[1].detail, /exactly one/);
});

test('autopilot finds and writes up to the daily target; drafts wait unless auto_send', async () => {
  const leads = Array.from({ length: 12 }, (_, i) => lead({ company: `Co${i}`, domain: `co${i}.com`, email: `p${i}@co${i}.com` }));
  const ctx = setup({ llm: { leads } });
  ctx.store.setProfile({ company_name: 'Acme', summary: 'We build agents', domain: 'acme.test' });
  ctx.store.setSender({ name: 'Robin', postal_address: '1 Main St, Toronto ON' });
  const c = ctx.store.createCampaign({ name: 'x', segment: 'y', auto_leads_per_day: 5 });
  ctx.store.updateCampaign(c.id, { status: 'active' });
  const r = await ctx.agent.autopilot();
  assert.equal(r.autopilot[0].found, 5);
  assert.equal(r.autopilot[0].written, 5);
  assert.equal(ctx.store.leads(c.id, { status: 'ready' }).length, 5, 'drafts wait for approval');
  // the day's target is met: nothing more today
  const again = await ctx.agent.autopilot();
  assert.equal(again.autopilot.length, 0);
  // next day with auto_send: queued straight away
  ctx.clock.advance(DAY + MIN);
  ctx.store.updateCampaign(c.id, { auto_send: true });
  const r3 = await ctx.agent.autopilot();
  assert.equal(r3.autopilot[0].queued, true);
  assert.equal(ctx.store.leads(c.id, { status: 'queued' }).length, 10);
  // paused campaigns are left alone
  ctx.clock.advance(DAY + MIN);
  ctx.agent.pause(c.id);
  assert.equal((await ctx.agent.autopilot()).autopilot.length, 0);
});

test('an older database gains the new columns on open', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'autogtm-mig-')), 'autogtm.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE campaigns (id TEXT PRIMARY KEY, name TEXT NOT NULL, segment TEXT NOT NULL DEFAULT '', titles TEXT NOT NULL DEFAULT '',
    geography TEXT NOT NULL DEFAULT '', company_size TEXT NOT NULL DEFAULT '', angle TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft',
    daily_limit INTEGER NOT NULL DEFAULT 20, followup_days TEXT NOT NULL DEFAULT '[3,5]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, launched_at INTEGER);
  CREATE TABLE leads (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, company TEXT NOT NULL, domain TEXT NOT NULL, website TEXT NOT NULL DEFAULT '',
    first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', email TEXT, email_source TEXT NOT NULL DEFAULT '',
    linkedin TEXT NOT NULL DEFAULT '', hook TEXT NOT NULL DEFAULT '', fit TEXT NOT NULL DEFAULT '', sources TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'new', inbox TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  INSERT INTO campaigns (id, name, created_at, updated_at) VALUES ('cmp_old', 'Old', 1, 1);`);
  db.close();
  const store = new Store(file);
  assert.equal(store.campaign('cmp_old').auto_leads_per_day, 0);
  const l = store.addLead('cmp_old', { company: 'X', domain: 'x.com', email: 'a@x.com', email_check: 'valid', country: 'ca' });
  assert.equal(l.email_check, 'valid');
  assert.equal(l.country, 'CA');
  store.close();
});
