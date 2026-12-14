import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, readyCampaign, T0, MIN, HOUR, DAY } from './helpers.js';
import { inSendWindow, inboxCap, localTime } from '../src/agent.js';

test('createAccount reads the site, saves the profile and makes three draft campaigns', async () => {
  const ctx = setup();
  const r = await ctx.agent.createAccount('acme.test');
  assert.equal(r.campaigns.length, 3);
  assert.equal(ctx.store.profile().company_name, 'Acme Analytics');
  assert.equal(ctx.store.profile().domain, 'acme.test');
  assert.equal(ctx.store.sender().company, 'Acme Analytics');
  assert.ok(r.campaigns.every((c) => c.status === 'draft'));
  const call = ctx.llm.calls[0];
  assert.equal(call.kind, 'structured');
  assert.match(call.prompt, /Know why users churn/);
  assert.doesNotMatch(call.prompt, /var x=1/, 'scripts are stripped');
});

test('createAccount falls back to web research when the site has no readable text', async () => {
  const ctx = setup();
  const { createAgent } = await import('../src/agent.js');
  const { fakeLookup } = await import('./helpers.js');
  const agent = createAgent({ ...ctx, lookup: fakeLookup, fetchImpl: async () => new Response('<div id=root></div>', { headers: { 'content-type': 'text/html' } }) });
  await agent.createAccount('spa.test');
  assert.equal(ctx.llm.calls[0].kind, 'research');
  assert.equal(ctx.llm.calls[0].submit.name, 'submit_profile');
});

test('createAccount refuses private addresses', async () => {
  const ctx = setup();
  await assert.rejects(ctx.agent.createAccount('http://127.0.0.1:8080'), /not public/);
  await assert.rejects(ctx.agent.createAccount('localhost'), /not public/);
  await assert.rejects(ctx.agent.createAccount('sneaky.internal-test'), /not public/, 'a name that resolves to a private address');
});

test('createAccount does not follow redirects into private networks', async () => {
  const ctx = setup();
  const { createAgent } = await import('../src/agent.js');
  const { fakeLookup } = await import('./helpers.js');
  const hops = [];
  const fetchImpl = async (u) => { hops.push(String(u)); return new Response('', { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }); };
  const agent = createAgent({ ...ctx, fetchImpl, lookup: fakeLookup });
  await agent.createAccount('acme.test').catch(() => {});
  assert.ok(hops.every((h) => !h.includes('169.254')), 'never requested the metadata address');
});

test('findLeads keeps real leads, guesses missing emails, drops bad and duplicate ones', async () => {
  const ctx = setup();
  const { campaigns } = await ctx.agent.createAccount('acme.test');
  const r = await ctx.agent.findLeads(campaigns[0].id, 5);
  const byCo = Object.fromEntries(r.added.map((l) => [l.company, l]));
  assert.equal(byCo['Beta Corp'].email, 'sam@beta.io');
  assert.equal(byCo['Beta Corp'].email_source, 'found');
  assert.equal(byCo['Gamma'].domain, 'gamma.dev', 'www. is stripped');
  assert.equal(byCo['Gamma'].email, 'ana.nunez@gamma.dev', 'accents are folded in guesses');
  assert.equal(byCo['Gamma'].email_source, 'guessed');
  assert.equal(byCo['NoMail'].email, null, 'a domain without mail servers gets no address');
  assert.equal(byCo['NoMail'].status, 'no_email');
  assert.equal(byCo['Bad Email'].email, 'di.ross@delta.io', 'an address off the company domain is replaced');
  assert.ok(r.skipped.some((s) => s.company === 'Incomplete'));
  // The prompt excludes our own domain.
  assert.match(ctx.llm.calls.at(-1).prompt, /acme\.test/);

  // Second run: the same companies are excluded and not added twice.
  const again = await ctx.agent.findLeads(campaigns[0].id, 5);
  assert.equal(again.added.length, 0);
  assert.match(ctx.llm.calls.at(-1).prompt, /beta\.io/);
});

test('findLeads with guessing off leaves missing emails empty', async () => {
  const ctx = setup({ config: { guessEmails: false } });
  const { campaigns } = await ctx.agent.createAccount('acme.test');
  const r = await ctx.agent.findLeads(campaigns[0].id, 5);
  assert.equal(r.added.find((l) => l.company === 'Gamma').email, null);
});

test('findLeads skips opted-out people and domains', async () => {
  const ctx = setup();
  const { campaigns } = await ctx.agent.createAccount('acme.test');
  ctx.store.suppress('sam@beta.io', 'test');
  ctx.store.suppress('gamma.dev', 'test');
  const r = await ctx.agent.findLeads(campaigns[0].id, 5);
  assert.ok(!r.added.some((l) => l.company === 'Beta Corp'));
  assert.ok(!r.added.some((l) => l.company === 'Gamma'));
});

test('findLeads needs a researched company', async () => {
  const ctx = setup();
  const c = ctx.store.createCampaign({ name: 'x', segment: 'y' });
  await assert.rejects(ctx.agent.findLeads(c.id), /Research your company first/);
});

test('writeEmails writes a first email and follow-ups for leads with addresses', async () => {
  const ctx = setup();
  const c = await readyCampaign(ctx);
  const leads = ctx.store.leads(c.id);
  const withEmail = leads.filter((l) => l.email);
  assert.ok(withEmail.every((l) => l.status === 'ready'));
  const msgs = ctx.store.messages(withEmail[0].id);
  assert.deepEqual(msgs.map((m) => [m.step, m.status]), [[0, 'draft'], [1, 'draft'], [2, 'draft']]);
  assert.match(msgs[0].subject, /quick idea/);
  assert.equal(leads.find((l) => !l.email).status, 'no_email');
});

test('writeEmails reports per-lead failures and carries on', async () => {
  let n = 0;
  const ctx = setup({ llm: { emailFail: () => ++n === 1 } });
  const { campaigns } = await ctx.agent.createAccount('acme.test');
  await ctx.agent.findLeads(campaigns[0].id, 5);
  const r = await ctx.agent.writeEmails(campaigns[0].id);
  assert.equal(r.failed.length, 1);
  assert.equal(r.written, 2);
});

test('launch refuses until the sender, footer address and inboxes are set', async () => {
  const ctx = setup({ config: { inboxes: [] } });
  const { campaigns } = await ctx.agent.createAccount('acme.test');
  assert.throws(() => ctx.agent.launch(campaigns[0].id), /sender name.*postal address.*inbox/);
});

test('launch queues ready leads, spreads them over inboxes and activates the campaign', async () => {
  const ctx = setup();
  const c = await readyCampaign(ctx);
  const r = ctx.agent.launch(c.id);
  assert.equal(r.queued, 3);
  assert.equal(ctx.store.campaign(c.id).status, 'active');
  const leads = ctx.store.leads(c.id).filter((l) => l.status === 'queued');
  assert.deepEqual(new Set(leads.map((l) => l.inbox)), new Set(['robin@out.acme.test', 'sales@out.acme.test']));
  const m = ctx.store.messages(leads[0].id);
  assert.deepEqual(m.map((x) => x.status), ['scheduled', 'pending', 'pending']);
});

test('sendDue sends one email per inbox per tick, inside the window, with footer and unsubscribe headers', async () => {
  const ctx = setup();
  const c = await readyCampaign(ctx);
  ctx.agent.launch(c.id);
  const r = await ctx.agent.sendDue();
  assert.equal(r.sent, 2, 'one per inbox');
  const m = ctx.mailer.sent[0];
  assert.match(m.text, /Robin Park\nFounder, Acme Analytics/);
  assert.match(m.text, /1 King St W, Toronto/);
  assert.match(m.text, /https:\/\/gtm\.acme\.test\/u\//);
  assert.match(m.headers['List-Unsubscribe'], /^<https:\/\/gtm\.acme\.test\/u\/.+>$/);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(m.messageId, /@out\.acme\.test>$/);

  // Right away: both inboxes are inside their gap.
  assert.equal((await ctx.agent.sendDue()).sent, 0);
  ctx.clock.advance(9 * MIN);
  assert.equal((await ctx.agent.sendDue()).sent, 1, 'the third lead goes after the gap');
});

test('nothing is sent outside working hours or on weekends', async () => {
  const ctx = setup();
  const c = await readyCampaign(ctx);
  ctx.agent.launch(c.id);
  ctx.clock.set(Date.parse('2026-12-16T03:00:00Z')); // 22:00 Tuesday in Toronto
  const r = await ctx.agent.sendDue();
  assert.equal(r.sent, 0);
  assert.equal(r.waiting, 3);
  ctx.clock.set(Date.parse('2026-12-19T16:00:00Z')); // Saturday
  assert.equal((await ctx.agent.sendDue()).sent, 0);
});

test('follow-ups go days later, in the same thread', async () => {
  const ctx = setup();
  const c = await readyCampaign(ctx);
  ctx.agent.launch(c.id);
  await ctx.agent.sendDue();
  const first = ctx.mailer.sent[0];
  const lead = ctx.store.leadByEmail(first.to);
  assert.equal(lead.status, 'contacted');
  const [, f1] = ctx.store.messages(lead.id);
  assert.equal(f1.status, 'scheduled');
  assert.equal(f1.send_after, T0 + 3 * DAY);

  ctx.clock.set(T0 + 3 * DAY + HOUR);
  ctx.mailer.sent.length = 0;
  for (let i = 0; i < 3; i++) { await ctx.agent.sendDue(); ctx.clock.advance(9 * MIN); }
  const follow = ctx.mailer.sent.find((m) => m.to === lead.email);
  assert.ok(follow, 'follow-up sent');
  assert.equal(follow.subject, `Re: ${first.subject}`);
  assert.equal(follow.inReplyTo, first.messageId);
  assert.deepEqual(follow.references, [first.messageId]);
  const sentAt = ctx.store.messages(lead.id)[1].sent_at;
  assert.equal(ctx.store.messages(lead.id)[2].send_after, sentAt + 5 * DAY);
});

test('a new inbox starts at 5 a day and ramps up by 5 every 3 days', () => {
  const inbox = { dailyCap: 25 };
  assert.equal(inboxCap(inbox, {}, T0), 5);
  assert.equal(inboxCap(inbox, { first_send_at: T0 }, T0 + 2 * DAY), 5);
  assert.equal(inboxCap(inbox, { first_send_at: T0 }, T0 + 3 * DAY), 10);
  assert.equal(inboxCap(inbox, { first_send_at: T0 }, T0 + 12 * DAY), 25);
  assert.equal(inboxCap(inbox, { first_send_at: T0 }, T0 + 30 * DAY), 25);
  assert.equal(inboxCap({ dailyCap: 30, rampDays: 1 }, { first_send_at: T0 }, T0 + 2 * DAY), 15);
});

test('daily caps hold back sending', async () => {
  const ctx = setup({ config: { minGapMinutes: 0 } });
  const c = await readyCampaign(ctx);
  ctx.store.updateCampaign(c.id, { daily_limit: 1 });
  ctx.agent.launch(c.id);
  assert.equal((await ctx.agent.sendDue()).sent, 1);
  ctx.clock.advance(MIN);
  const r = await ctx.agent.sendDue();
  assert.equal(r.sent, 0);
  assert.ok(r.waiting > 0);
});

test('a send failure is recorded; an auth failure stops the run', async () => {
  const ctx = setup();
  const c = await readyCampaign(ctx);
  ctx.agent.launch(c.id);
  ctx.mailer.failWith(new Error('535 Authentication failed'));
  const r = await ctx.agent.sendDue();
  assert.equal(r.failed, 1);
  assert.equal(r.sent, 0, 'stopped after an auth error');
  assert.ok(ctx.store.events().some((e) => e.kind === 'email.failed'));
});

test('pause stops sending', async () => {
  const ctx = setup();
  const c = await readyCampaign(ctx);
  ctx.agent.launch(c.id);
  ctx.agent.pauseAll();
  assert.equal(ctx.store.campaign(c.id).status, 'paused');
  assert.equal((await ctx.agent.sendDue()).sent, 0);
});

async function contacted(ctx) {
  const c = await readyCampaign(ctx);
  ctx.agent.launch(c.id);
  await ctx.agent.pollReplies(); // first poll records the inbox position
  await ctx.agent.sendDue();
  const first = ctx.mailer.sent[0];
  return { c, first, lead: ctx.store.leadByEmail(first.to) };
}

test('an interested reply stops the sequence and drafts an answer for approval', async () => {
  const ctx = setup();
  const { first, lead } = await contacted(ctx);
  ctx.mailer.deliver(first.inbox, { message_id: '<r1@beta.io>', in_reply_to: first.messageId, from_email: lead.email, subject: `Re: ${first.subject}`, body: 'Interested, tell me more' });
  const r = await ctx.agent.pollReplies();
  assert.equal(r.received, 1);
  assert.equal(r.triaged, 1);
  const reply = ctx.store.replies()[0];
  assert.equal(reply.intent, 'interested');
  assert.equal(reply.status, 'drafted');
  assert.match(reply.draft, /cal\.example/);
  assert.equal(ctx.store.lead(lead.id).status, 'interested');
  assert.ok(ctx.store.messages(lead.id).slice(1).every((m) => m.status === 'cancelled'));
  assert.ok(ctx.mailer.sent.every((m) => m.to !== lead.email || m.messageId === first.messageId), 'nothing auto-sent');

  ctx.mailer.sent.length = 0;
  await ctx.agent.sendReply(reply.id, 'Hi Sam,\n\nHappy to. Pick a time: https://cal.example/intro');
  const sent = ctx.mailer.sent[0];
  assert.equal(sent.to, lead.email);
  assert.equal(sent.inReplyTo, '<r1@beta.io>');
  assert.equal(sent.subject, `Re: ${first.subject}`);
  assert.ok(sent.references.includes(first.messageId));
  assert.equal(ctx.store.reply(reply.id).status, 'sent');
  await assert.rejects(ctx.agent.sendReply(reply.id), /Already answered/);
});

test('with auto-reply on, drafted answers are sent straight away', async () => {
  const ctx = setup({ config: { autoReply: true } });
  const { first, lead } = await contacted(ctx);
  ctx.mailer.deliver(first.inbox, { message_id: '<r2@beta.io>', in_reply_to: first.messageId, from_email: lead.email, subject: 'Re: x', body: 'interested!' });
  ctx.mailer.sent.length = 0;
  await ctx.agent.pollReplies();
  assert.equal(ctx.mailer.sent.length, 1);
  assert.equal(ctx.store.replies()[0].status, 'sent');
});

test('an unsubscribe reply suppresses the address for good', async () => {
  const ctx = setup();
  const { first, lead } = await contacted(ctx);
  ctx.mailer.deliver(first.inbox, { message_id: '<r3@beta.io>', from_email: lead.email, subject: 'Re: x', body: 'Please stop emailing me' });
  await ctx.agent.pollReplies();
  assert.equal(ctx.store.lead(lead.id).status, 'unsubscribed');
  assert.ok(ctx.store.isSuppressed(lead.email));
  assert.equal(ctx.store.replies()[0].status, 'closed');
});

test('replies from strangers are ignored and not stored', async () => {
  const ctx = setup();
  const { first } = await contacted(ctx);
  ctx.mailer.deliver(first.inbox, { message_id: '<x@else.com>', from_email: 'friend@else.com', subject: 'lunch?', body: 'hi' });
  const r = await ctx.agent.pollReplies();
  assert.equal(r.received, 0);
  assert.equal(ctx.store.replies().length, 0);
});

test('the same reply is only processed once', async () => {
  const ctx = setup();
  const { first, lead } = await contacted(ctx);
  const msg = { message_id: '<dup@beta.io>', in_reply_to: first.messageId, from_email: lead.email, subject: 'Re: x', body: 'no thanks' };
  ctx.mailer.deliver(first.inbox, msg);
  ctx.mailer.deliver(first.inbox, msg);
  const r = await ctx.agent.pollReplies();
  assert.equal(r.received, 1);
});

test('bounces mark the lead, suppress it and pause a campaign with too many', async () => {
  const ctx = setup();
  const { c, first, lead } = await contacted(ctx);
  ctx.mailer.deliver(first.inbox, { message_id: '<b1@mx>', from_email: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Failure)', body: '', bounce: { recipient: lead.email } });
  await ctx.agent.pollReplies();
  assert.equal(ctx.store.lead(lead.id).status, 'bounced');
  assert.ok(ctx.store.isSuppressed(lead.email));
  assert.equal(ctx.store.campaign(c.id).status, 'active', 'too few sends to judge');
  assert.ok(ctx.llm.calls.every((x) => !/intent/.test(Object.keys(x.schema?.properties || {}).join())), 'bounces are not sent to the model');

  // 20 contacted with 2 bounced (10%) trips the breaker.
  for (let i = 0; i < 20; i++) {
    const l = ctx.store.addLead(c.id, { company: `C${i}`, domain: `c${i}.io`, first_name: 'A', email: `a@c${i}.io`, status: 'contacted' });
    const m = ctx.store.addMessage({ lead_id: l.id, campaign_id: c.id, step: 0, subject: 's', body: 'b' });
    ctx.store.updateMessage(m.id, { status: 'sent', sent_at: T0, message_id: `<m${i}@x>` });
  }
  ctx.mailer.deliver(first.inbox, { message_id: '<b2@mx>', from_email: 'postmaster@x', subject: 'Undeliverable', body: '', bounce: { recipient: null }, in_reply_to: '<m3@x>' });
  await ctx.agent.pollReplies();
  assert.equal(ctx.store.campaign(c.id).status, 'paused');
  assert.ok(ctx.store.events().some((e) => e.kind === 'campaign.auto_paused'));
});

test('a reply left untriaged when the budget ran out is triaged on a later poll', async () => {
  const ctx = setup();
  const { first, lead } = await contacted(ctx);
  const realStructured = ctx.llm.structured;
  ctx.llm.structured = async () => { throw Object.assign(new Error('budget'), { name: 'BudgetError' }); };
  ctx.mailer.deliver(first.inbox, { message_id: '<r9@beta.io>', in_reply_to: first.messageId, from_email: lead.email, subject: 'Re: x', body: 'no thanks' });
  await ctx.agent.pollReplies();
  assert.equal(ctx.store.replies()[0].status, 'new');
  ctx.llm.structured = realStructured;
  await ctx.agent.pollReplies();
  assert.equal(ctx.store.replies()[0].status, 'closed');
  assert.equal(ctx.store.lead(lead.id).status, 'not_interested');
});

test('unsubscribe cancels everything pending', async () => {
  const ctx = setup();
  const { lead } = await contacted(ctx);
  assert.ok(ctx.agent.unsubscribe(lead.id));
  assert.ok(ctx.store.isSuppressed(lead.email));
  assert.ok(ctx.store.messages(lead.id).slice(1).every((m) => m.status === 'cancelled'));
  assert.equal(ctx.agent.unsubscribe('lead_missing'), false);
});

test('send window and local time helpers', () => {
  assert.deepEqual(localTime(T0, 'America/Toronto'), { weekday: 2, hour: 10 });
  assert.equal(inSendWindow(T0, {}), true);
  assert.equal(inSendWindow(T0, { timezone: 'Asia/Tokyo' }), false); // midnight in Tokyo
  assert.equal(inSendWindow(T0, { start_hour: 11 }), false);
});

test('status reports what blocks sending', async () => {
  const ctx = setup({ config: { inboxes: [], baseUrl: 'http://localhost:8080' } });
  const s = ctx.agent.status();
  assert.equal(s.launch_problems.length, 4);
});
