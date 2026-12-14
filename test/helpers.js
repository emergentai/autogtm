// Fakes for everything outside the process: Claude, SMTP/IMAP, DNS and websites.
// The test suite never makes a network call and needs no API key.
import { Store } from '../src/store.js';
import { createAgent } from '../src/agent.js';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';

// Tuesday 15 December 2026, 10:00 in Toronto: inside the default sending window.
export const T0 = Date.parse('2026-12-15T15:00:00Z');
export const MIN = 60000, HOUR = 3600000, DAY = 86400000;

export function clock(start = T0) {
  let t = start;
  return { now: () => t, set: (v) => { t = v; }, advance: (ms) => { t += ms; return t; } };
}

export const PROFILE = {
  company_name: 'Acme Analytics',
  summary: 'Acme gives small SaaS teams product analytics without a data engineer.',
  offer: 'A 14-day pilot on their own data',
  value_props: ['See churn risk weekly', 'No SQL needed'],
  proof_points: ['Used by 40 startups'],
  segments: [
    { name: 'Seed SaaS founders', description: 'Seed-stage B2B SaaS, 5-30 people, just launched', titles: 'Founder, CEO', company_size: '5-30', geography: 'US, Canada', angle: 'Know why users churn' },
    { name: 'Product leads at Series A', description: 'Series A SaaS hiring their first PM', titles: 'Head of Product', company_size: '30-100', geography: 'US', angle: 'Answers without SQL' },
    { name: 'Agencies', description: 'Product agencies building SaaS for clients', titles: 'Founder', company_size: '10-50', geography: 'Europe', angle: 'Analytics for every client' },
  ],
};

export const LEADS = [
  { company: 'Beta Corp', domain: 'beta.io', first_name: 'Sam', last_name: 'Lee', title: 'CEO', email: 'sam@beta.io', linkedin_url: '', fit: 'Seed SaaS', hook: 'Launched v2 last week', source_url: 'https://beta.io/blog/v2' },
  { company: 'Gamma', domain: 'www.gamma.dev', first_name: 'Ana', last_name: 'Núñez', title: 'Founder', email: '', linkedin_url: '', fit: 'Seed SaaS', hook: 'Hiring a growth lead', source_url: 'https://gamma.dev/jobs' },
  { company: 'NoMail', domain: 'nomail.test', first_name: 'Bo', last_name: 'Kim', title: 'CEO', email: '', linkedin_url: '', fit: 'x', hook: 'y', source_url: '' },
  { company: 'Bad Email', domain: 'delta.io', first_name: 'Di', last_name: 'Ross', title: 'CEO', email: 'di@gmail.com', linkedin_url: '', fit: 'x', hook: 'Raised a seed round', source_url: '' },
  { company: 'Incomplete', domain: '', first_name: 'X', last_name: 'Y', title: 'CEO', email: '', linkedin_url: '', fit: '', hook: '', source_url: '' },
];

/** A fake LLM: answers by which schema it was asked for, and records every call. */
export function fakeLLM(store, overrides = {}) {
  const calls = [];
  return {
    model: 'fake-model',
    calls,
    async structured(req) {
      calls.push({ kind: 'structured', ...req });
      store?.addSpend(0.01);
      const props = Object.keys(req.schema.properties);
      if (props.includes('segments')) return structuredClone(overrides.profile || PROFILE);
      if (props.includes('followups')) {
        if (overrides.emailFail?.(req)) throw new Error('model hiccup');
        const name = (req.prompt.match(/Name: (\S+)/) || [])[1];
        return { subject: `quick idea for ${name}`, body: `Hi ${name},\n\nSaw your launch. Worth a look?`, followups: [{ body: `Hi ${name},\n\nOne more thought.` }, { body: `Hi ${name},\n\nClosing the loop.` }] };
      }
      if (props.includes('intent')) {
        const text = (req.prompt.match(/<reply[^>]*>\n([\s\S]*?)\n<\/reply>/) || [])[1] || '';
        if (/unsubscribe|stop emailing/i.test(text)) return { intent: 'unsubscribe', summary: 'Wants no more email', draft: '' };
        if (/no thanks/i.test(text)) return { intent: 'not_interested', summary: 'Not interested', draft: '' };
        if (/out of (the )?office/i.test(text)) return { intent: 'out_of_office', summary: 'Away', draft: '' };
        if (/interested|tell me more/i.test(text)) return { intent: 'interested', summary: 'Wants to talk', draft: 'Hi,\n\nGreat. Here is my calendar: https://cal.example/intro' };
        return { intent: 'other', summary: 'Unclear', draft: '' };
      }
      throw new Error('fakeLLM: unexpected schema ' + props.join(','));
    },
    async research(req) {
      calls.push({ kind: 'research', ...req });
      store?.addSpend(0.05, { searches: 3 });
      if (req.submit.name === 'submit_leads') return { leads: structuredClone(overrides.leads || LEADS) };
      return structuredClone(overrides.profile || PROFILE);
    },
  };
}

/** Records sends; serves queued incoming messages on the next fetch. */
export function fakeMailer() {
  const sent = [], inbound = new Map();
  let uid = 100, failNext = null;
  return {
    sent,
    failWith(err) { failNext = err; },
    deliver(inboxEmail, msg) {
      if (!inbound.has(inboxEmail)) inbound.set(inboxEmail, []);
      inbound.get(inboxEmail).push({ uid: ++uid, in_reply_to: null, references: [], subject: '', body: '', received_at: Date.now(), bounce: null, ...msg });
    },
    async send(inbox, m) {
      if (failNext) { const e = failNext; failNext = null; throw e; }
      sent.push({ inbox: inbox.email, ...m });
      return { messageId: m.messageId };
    },
    async fetchNew(inbox, { lastUid, uidValidity }) {
      if (!lastUid) return { messages: [], lastUid: uid, uidValidity: 'v1' };
      const msgs = (inbound.get(inbox.email) || []).filter((m) => m.uid > lastUid);
      inbound.set(inbox.email, []);
      return { messages: msgs, lastUid: Math.max(lastUid, ...msgs.map((m) => m.uid)), uidValidity };
    },
    close() {},
  };
}

export const fakeResolver = {
  async resolveMx(d) { if (d === 'nomail.test') throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); return [{ exchange: 'mx.' + d, priority: 10 }]; },
  async resolve4(d) { if (d === 'nomail.test') throw new Error('ENOTFOUND'); return ['1.2.3.4']; },
};

export const fakeLookup = async (host) => (host.endsWith('.internal-test') ? [{ address: '10.0.0.5', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]);

export const SITE_HTML = `<html><head><title>Acme Analytics</title><meta name="description" content="Product analytics for small SaaS teams"></head>
<body><script>var x=1</script><h1>Know why users churn</h1><p>Acme gives small SaaS teams product analytics without a data engineer. ${'Trusted by forty startups across North America. '.repeat(10)}</p></body></html>`;

export function fakeFetch(html = SITE_HTML) {
  const seen = [];
  const f = async (url) => {
    seen.push(String(url));
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  f.seen = seen;
  return f;
}

export const INBOXES = [
  { email: 'robin@out.acme.test', name: 'Robin Park', user: 'robin@out.acme.test', password: 'x', smtpHost: 'h', smtpPort: 465, imapHost: 'h', imapPort: 993, dailyCap: 30 },
  { email: 'sales@out.acme.test', name: 'Robin Park', user: 'sales@out.acme.test', password: 'x', smtpHost: 'h', smtpPort: 465, imapHost: 'h', imapPort: 993, dailyCap: 30 },
];

export function testConfig(extra = {}) {
  return { ...loadConfig({}), baseUrl: 'https://gtm.acme.test', secret: 'test-secret', apiKey: 'test-key', inboxes: INBOXES, minGapMinutes: 4, worker: false, ...extra };
}

/** A fully wired agent over an in-memory database. */
export function setup({ config: extra, llm: llmOverrides, random = () => 0 } = {}) {
  const c = clock();
  const store = new Store(':memory:', { now: c.now });
  const llm = fakeLLM(store, llmOverrides);
  const mailer = fakeMailer();
  const config = testConfig(extra);
  const agent = createAgent({ store, llm, mailer, config, fetchImpl: fakeFetch(), resolver: fakeResolver, lookup: fakeLookup, random });
  return { clock: c, store, llm, mailer, config, agent };
}

export function setupApp({ config: extra, waitMs = 5000 } = {}) {
  const c = clock(Date.now());
  const store = new Store(':memory:', { now: c.now });
  const llm = fakeLLM(store);
  const mailer = fakeMailer();
  const config = testConfig(extra);
  const app = createApp(config, { store, llm, mailer, fetchImpl: fakeFetch(), resolver: fakeResolver, lookup: fakeLookup, waitMs });
  return { app, store, llm, mailer, config, clock: c };
}

/** Researches, finds leads, writes emails and sets the sender: a campaign ready to launch. */
export async function readyCampaign(ctx) {
  const { agent, store } = ctx;
  const { campaigns } = await agent.createAccount('acme.test');
  store.setSender({ name: 'Robin Park', title: 'Founder', postal_address: '1 King St W, Toronto, ON', booking_url: 'https://cal.example/intro' });
  await agent.findLeads(campaigns[0].id, 5);
  await agent.writeEmails(campaigns[0].id);
  return campaigns[0];
}
