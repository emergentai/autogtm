// The outbound agent: research -> find buyers -> write emails -> send -> handle replies.
// Every step is a plain function over the store, so the web UI, the API, MCP and the CLI share it.
import { checkDomain, inboxDomains } from './domains.js';
import { resolveEmail } from './verify.js';
import { fetchSite, normalizeUrl, acceptsMail, guessEmail, EMAIL_RE, domainFromUrl } from './web.js';
import { composeText, newMessageId, unsubscribeToken } from './mailer.js';
import {
  PROFILE_SYSTEM, PROFILE_SCHEMA, profilePrompt,
  LEADS_SYSTEM, LEADS_SUBMIT, leadsPrompt,
  EMAIL_SYSTEM, EMAIL_SCHEMA, emailPrompt,
  REPLY_SYSTEM, REPLY_SCHEMA, replyPrompt,
} from './prompts.js';

const DAY = 86400000;
const STOPPED = new Set(['excluded', 'replied', 'interested', 'not_interested', 'bounced', 'unsubscribed']);

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.name = 'UserError'; this.status = status; }
}

/** Weekday (1 = Monday) and hour in a time zone. */
export function localTime(t, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return { weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday) + 1, hour: Number(parts.hour) };
}

/** Emails go out on weekdays, during working hours in the sender's time zone. */
export function inSendWindow(t, { timezone = 'America/Toronto', start_hour = 9, end_hour = 17 } = {}) {
  const { weekday, hour } = localTime(t, timezone);
  return weekday >= 1 && weekday <= 5 && hour >= start_hour && hour < end_hour;
}

/** A new inbox starts slowly and ramps up, so providers learn to trust it. */
export function inboxCap(inbox, state, t) {
  if (!state.first_send_at) return Math.min(inbox.dailyCap, 5);
  // +5 every rampDays (default 3): about 2 weeks to reach 25. Faster ramps get new inboxes flagged.
  const days = Math.floor((t - state.first_send_at) / DAY);
  return Math.min(inbox.dailyCap, 5 + 5 * Math.floor(days / (inbox.rampDays || 3)));
}

const cleanSubject = (s) => String(s || '').replace(/^\s*((re|fwd?|aw)\s*:\s*)+/i, '').trim();

/**
 * @param {{ store: import('./store.js').Store, llm: any, mailer: any, config: any, fetchImpl?: typeof fetch, resolver?: any, lookup?: any, random?: () => number }} deps
 */
export function createAgent({ store, llm, mailer, config, fetchImpl = fetch, resolver, lookup, random = Math.random, verifier = null, finder = null }) {
  const now = () => store.now();

  // ------------------------------------------------------------ 1. research the company
  async function createAccount(website) {
    const url = normalizeUrl(website).toString();
    const text = await fetchSite(url, { fetchImpl, ...(lookup ? { lookup } : {}) });
    let profile;
    if (text.length < 300) {
      // A site that renders in the browser: let Claude read it with web search instead.
      profile = await llm.research({
        system: PROFILE_SYSTEM,
        prompt: `Research ${url} on the web, then submit the go-to-market profile.`,
        submit: { name: 'submit_profile', description: 'Submit the profile', schema: PROFILE_SCHEMA },
        maxSearches: 5,
      });
    } else {
      profile = await llm.structured({ system: PROFILE_SYSTEM, prompt: profilePrompt(url, text), schema: PROFILE_SCHEMA, effort: 'medium' });
    }
    profile.website = url;
    profile.domain = domainFromUrl(url);
    store.setProfile(profile);
    if (profile.company_name && !store.sender().company) store.setSender({ company: profile.company_name });
    const campaigns = (profile.segments || []).slice(0, 3).map((s) => store.createCampaign({
      name: s.name, segment: s.description, titles: s.titles, geography: s.geography, company_size: s.company_size, angle: s.angle,
    }));
    store.log('account.researched', { website: url, segments: campaigns.length });
    return { profile, campaigns };
  }

  function needCampaign(cid) {
    const c = store.campaign(cid);
    if (!c) throw new UserError(`No campaign ${cid}`, 404);
    return c;
  }

  // ------------------------------------------------------------ 2. find buyers
  async function findLeads(cid, count = 10) {
    const campaign = needCampaign(cid);
    const profile = store.profile();
    if (!profile.summary) throw new UserError('Research your company first (create_account with your website).');
    count = Math.max(1, Math.min(25, Number(count) || 10));
    const exclude = [...new Set([profile.domain, ...store.knownDomains(), ...store.suppressions().filter((s) => !s.value.includes('@')).map((s) => s.value)].filter(Boolean))];
    const found = await llm.research({
      system: LEADS_SYSTEM,
      prompt: leadsPrompt({ profile, campaign, count, exclude }),
      submit: LEADS_SUBMIT,
      maxSearches: Math.min(30, 6 + count * 2),
    });
    const added = [], skipped = [];
    for (const raw of found.leads || []) {
      if (added.length >= count) break; // excluded and duplicate leads don't count toward the batch
      const domain = String(raw.domain || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
      if (!domain || !raw.first_name || exclude.includes(domain)) { skipped.push({ company: raw.company, why: 'excluded or incomplete' }); continue; }
      let email = String(raw.email || '').trim().toLowerCase(), source = 'found', check = '';
      if (email && (!EMAIL_RE.test(email) || !email.endsWith('@' + domain) && !email.endsWith('.' + domain))) email = '';
      const country = String(raw.country || '').trim().toUpperCase().slice(0, 2) || (domain.endsWith('.ca') ? 'CA' : '');
      const emailSourceUrl = email && /^https?:\/\//.test(raw.email_source_url || '') ? raw.email_source_url : '';
      // CASL: a Canadian may only be emailed without prior consent at an address they published
      // themselves (implied consent by conspicuous publication). Keep the page that shows it.
      const publishedOnly = config.casl && country === 'CA';
      if (publishedOnly && !emailSourceUrl) email = '';
      if (!email && publishedOnly) { /* no published address: no email for this lead */ }
      else if (!(await acceptsMail(domain, resolver ? { resolver } : undefined))) email = '';
      else if (verifier) {
        // Verify the published address, or find one that verifies among the common patterns.
        let r;
        try { r = await resolveEmail(verifier, { email, first: raw.first_name, last: raw.last_name, domain, finder: publishedOnly ? null : finder, maxTries: publishedOnly ? 0 : 4 }); } catch (e) {
          store.log('verify.failed', { error: String(e.message || e).slice(0, 200), domain }, { campaignId: cid });
          r = null;
        }
        const published = r && email && r.email === email;
        if (!r) email = '';
        else if (r.check === 'valid' || published || config.sendCatchAll) { source = r.source || (published ? 'found' : 'guessed'); email = r.email; check = r.check; }
        else email = ''; // an unconfirmable guess at a catch-all domain: too likely to bounce
      } else if (!email && config.guessEmails && !publishedOnly) { email = guessEmail(raw.first_name, raw.last_name, domain) || ''; source = 'guessed'; }
      if (email && store.isSuppressed(email)) { skipped.push({ company: raw.company, why: 'opted out' }); continue; }
      const lead = store.addLead(cid, {
        company: raw.company, domain, website: `https://${domain}`, first_name: raw.first_name, last_name: raw.last_name, title: raw.title,
        email: email || null, email_source: email ? source : '', email_check: email ? check : '', linkedin: raw.linkedin_url, hook: raw.hook, fit: raw.fit,
        country, sources: [raw.source_url, emailSourceUrl].filter(Boolean),
      });
      if (lead) { added.push(lead); exclude.push(domain); } else skipped.push({ company: raw.company, why: 'already a lead' });
    }
    store.log('leads.found', { added: added.length, skipped: skipped.length }, { campaignId: cid });
    return { added, skipped };
  }

  // ------------------------------------------------------------ 3. write emails
  async function writeEmails(cid, { leadIds } = {}) {
    const campaign = needCampaign(cid);
    const profile = store.profile(), sender = store.sender();
    const targets = store.leads(cid, { status: 'new' }).filter((l) => l.email && (!leadIds || leadIds.includes(l.id)));
    const followups = campaign.followup_days.length;
    const written = [], failed = [];
    // A few at a time: fast, but gentle on rate limits.
    for (let i = 0; i < targets.length; i += 4) {
      await Promise.all(targets.slice(i, i + 4).map(async (lead) => {
        try {
          const out = await llm.structured({ system: EMAIL_SYSTEM, prompt: emailPrompt({ profile, sender, campaign, lead, followups }), schema: EMAIL_SCHEMA });
          store.tx(() => {
            store.addMessage({ lead_id: lead.id, campaign_id: cid, step: 0, subject: out.subject, body: out.body });
            (out.followups || []).slice(0, followups).forEach((f, n) => store.addMessage({ lead_id: lead.id, campaign_id: cid, step: n + 1, subject: '', body: f.body }));
            store.updateLead(lead.id, { status: 'ready' });
          });
          written.push(lead.id);
        } catch (e) {
          if (e.name === 'BudgetError') throw e;
          failed.push({ lead: lead.id, error: e.message });
        }
      }));
    }
    store.log('emails.written', { written: written.length, failed: failed.length }, { campaignId: cid });
    return { written: written.length, failed };
  }

  // ------------------------------------------------------------ 4. launch, pause
  function launchProblems() {
    const s = store.sender(), problems = [];
    if (!s.name) problems.push('the sender name');
    if (!s.postal_address) problems.push('a postal address for the email footer (anti-spam law requires one)');
    if (!config.inboxes.length) problems.push('at least one sending inbox (AUTOGTM_INBOXES)');
    if (!config.baseUrl || /localhost|127\.0\.0\.1/.test(config.baseUrl)) if (!config.dryRun) problems.push('a public AUTOGTM_BASE_URL, so unsubscribe links work');
    return problems;
  }

  function launch(cid) {
    const campaign = needCampaign(cid);
    const problems = launchProblems();
    if (problems.length) throw new UserError(`Before sending, set ${problems.join(', ')}.`);
    const ready = store.leads(cid, { status: 'ready' });
    if (!ready.length && campaign.status !== 'paused') throw new UserError('No leads with written emails yet. Find leads and write emails first.');
    const t = now();
    store.tx(() => {
      for (const lead of ready) {
        if (store.isSuppressed(lead.email)) { store.updateLead(lead.id, { status: 'unsubscribed' }); continue; }
        // Each prospect gets one inbox for the whole conversation: the least loaded one.
        const inbox = [...config.inboxes].sort((a, b) => store.inboxLoad(a.email) - store.inboxLoad(b.email))[0].email;
        store.updateLead(lead.id, { status: 'queued', inbox });
        for (const m of store.messages(lead.id)) {
          if (m.status !== 'draft') continue;
          store.updateMessage(m.id, m.step === 0 ? { status: 'scheduled', send_after: t } : { status: 'pending' });
        }
      }
      store.updateCampaign(cid, { status: 'active', launched_at: campaign.launched_at || t });
    });
    store.log('campaign.launched', { queued: ready.length }, { campaignId: cid });
    return { campaign: store.campaign(cid), queued: ready.length };
  }

  function pause(cid) {
    needCampaign(cid);
    store.updateCampaign(cid, { status: 'paused' });
    store.log('campaign.paused', {}, { campaignId: cid });
    return store.campaign(cid);
  }

  function pauseAll() {
    for (const c of store.campaigns()) if (c.status === 'active') pause(c.id);
    return store.campaigns();
  }

  // ------------------------------------------------------------ 5. send
  let ticking = false;

  async function sendDue(t = now()) {
    const result = { sent: 0, failed: 0, waiting: 0 };
    const sender = store.sender();
    if (!config.inboxes.length || !sender.postal_address) return result;
    if (!inSendWindow(t, sender)) { result.waiting = store.dueMessages(t).length; return result; }
    const used = new Set();
    for (const m of store.dueMessages(t)) {
      const lead = store.lead(m.lead_id);
      if (!lead || STOPPED.has(lead.status) || store.isSuppressed(lead.email)) { store.cancelPending(m.lead_id); continue; }
      const campaign = store.campaign(m.campaign_id);
      if (store.sentSince(t - DAY, { campaignId: campaign.id }) >= campaign.daily_limit) { result.waiting++; continue; }
      const inbox = config.inboxes.find((i) => i.email === lead.inbox);
      if (!inbox) { result.waiting++; continue; }
      if (used.has(inbox.email)) { result.waiting++; continue; }
      const st = store.inboxState(inbox.email);
      if (st.next_send_at && st.next_send_at > t) { result.waiting++; continue; }
      if (store.sentSince(t - DAY, { inbox: inbox.email }) >= inboxCap(inbox, st, t)) { result.waiting++; continue; }
      used.add(inbox.email);

      const thread = store.messages(lead.id);
      const first = thread.find((x) => x.step === 0);
      const priorIds = thread.filter((x) => x.step < m.step && x.message_id).map((x) => x.message_id);
      const unsubscribeUrl = `${config.baseUrl}/u/${unsubscribeToken(lead.id, config.secret)}`;
      const messageId = newMessageId(inbox.email);
      const name = inbox.name || sender.name;
      try {
        await mailer.send(inbox, {
          to: lead.email,
          subject: m.step === 0 ? m.subject : `Re: ${cleanSubject(first?.subject)}`,
          text: composeText({ body: m.body, sender: { ...sender, name, website: sender.website || store.profile().domain || '' }, unsubscribeUrl }),
          messageId,
          inReplyTo: priorIds.at(-1),
          references: priorIds.length ? priorIds : undefined,
          headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        });
      } catch (e) {
        store.updateMessage(m.id, { status: 'failed', error: String(e.message || e).slice(0, 500) });
        store.log('email.failed', { error: String(e.message || e).slice(0, 300), inbox: inbox.email }, { campaignId: campaign.id, leadId: lead.id });
        result.failed++;
        if (/auth|credentials|535|534/i.test(String(e.message))) break; // a broken inbox: stop, don't burn the queue
        continue;
      }
      const gap = config.minGapMinutes * 60000 * (1 + random()); // jitter, so sends don't look machine-timed
      store.tx(() => {
        store.updateMessage(m.id, { status: 'sent', sent_at: t, inbox: inbox.email, message_id: messageId });
        store.updateInbox(inbox.email, { first_send_at: st.first_send_at || t, last_sent_at: t, next_send_at: t + gap });
        const next = thread.find((x) => x.step === m.step + 1 && x.status === 'pending');
        if (next) store.updateMessage(next.id, { status: 'scheduled', send_after: t + (campaign.followup_days[m.step] || 3) * DAY });
        if (['queued', 'ready'].includes(lead.status)) store.updateLead(lead.id, { status: 'contacted' });
      });
      store.log('email.sent', { step: m.step, to: lead.email, inbox: inbox.email }, { campaignId: campaign.id, leadId: lead.id });
      result.sent++;
    }
    return result;
  }

  // ------------------------------------------------------------ 6. replies
  function threadText(leadId) {
    return store.messages(leadId).filter((m) => m.status === 'sent').map((m) => `[${new Date(m.sent_at).toISOString().slice(0, 10)}] ${m.subject ? `Subject: ${m.subject}\n` : ''}${m.body}`).join('\n\n');
  }

  function checkBounceRate(campaignId) {
    const s = store.campaignStats(campaignId);
    if (s.contacted >= 20 && s.bounced / s.contacted > (config.maxBouncePct ?? 3) / 100 && store.campaign(campaignId).status === 'active') {
      store.updateCampaign(campaignId, { status: 'paused' });
      store.log('campaign.auto_paused', { reason: `bounce rate ${(100 * s.bounced / s.contacted).toFixed(1)}%` }, { campaignId });
    }
  }

  async function ingest(inbox, msg) {
    if (msg.from_email === inbox.email) return null;
    const ours = [msg.in_reply_to, ...(msg.references || [])].filter(Boolean).map((r) => store.messageByMessageId(r)).find(Boolean);
    if (msg.bounce) {
      const lead = msg.bounce.recipient ? store.leadByEmail(msg.bounce.recipient) : ours && store.lead(ours.lead_id);
      if (!lead) return null;
      store.cancelPending(lead.id);
      store.updateLead(lead.id, { status: 'bounced' });
      store.suppress(lead.email, 'bounced');
      store.addReply({ ...msg, lead_id: lead.id, inbox: inbox.email, status: 'closed' });
      store.log('email.bounced', { email: lead.email }, { campaignId: lead.campaign_id, leadId: lead.id });
      checkBounceRate(lead.campaign_id);
      return null;
    }
    const lead = (ours && store.lead(ours.lead_id)) || store.leadByEmail(msg.from_email);
    if (!lead) return null; // not one of our conversations: leave it alone
    const reply = store.addReply({ ...msg, lead_id: lead.id, inbox: inbox.email });
    if (!reply) return null;
    store.cancelPending(lead.id);
    if (!STOPPED.has(lead.status)) store.updateLead(lead.id, { status: 'replied' });
    store.log('reply.received', { from: msg.from_email }, { campaignId: lead.campaign_id, leadId: lead.id });
    return reply;
  }

  async function triage(rid) {
    const reply = store.reply(rid);
    const lead = reply.lead_id && store.lead(reply.lead_id);
    const out = await llm.structured({
      system: REPLY_SYSTEM, schema: REPLY_SCHEMA,
      prompt: replyPrompt({ profile: store.profile(), sender: store.sender(), lead, thread: lead && threadText(lead.id), reply }),
    });
    const patch = { intent: out.intent, summary: out.summary, draft: out.draft || null, handled_at: now() };
    if (out.intent === 'unsubscribe' || out.intent === 'not_interested') {
      store.suppress(reply.from_email, out.intent);
      if (lead) store.updateLead(lead.id, { status: out.intent === 'unsubscribe' ? 'unsubscribed' : 'not_interested' });
      patch.status = 'closed';
    } else if (['interested', 'question', 'referral'].includes(out.intent) && out.draft) {
      if (lead && out.intent === 'interested') store.updateLead(lead.id, { status: 'interested' });
      patch.status = 'drafted';
    } else if (out.intent === 'other') {
      patch.status = 'needs_review';
    } else {
      patch.status = 'closed';
    }
    store.updateReply(rid, patch);
    store.log('reply.triaged', { intent: out.intent }, { campaignId: lead?.campaign_id, leadId: lead?.id });
    if (patch.status === 'drafted' && config.autoReply) await sendReply(rid);
    return store.reply(rid);
  }

  async function pollReplies() {
    const result = { received: 0, triaged: 0, errors: [] };
    for (const inbox of config.inboxes) {
      try {
        const st = store.inboxState(inbox.email);
        const got = await mailer.fetchNew(inbox, { lastUid: st.last_uid, uidValidity: st.uid_validity });
        for (const msg of got.messages) if (await ingest(inbox, msg)) result.received++;
        store.updateInbox(inbox.email, { last_uid: got.lastUid, uid_validity: got.uidValidity });
      } catch (e) {
        result.errors.push(`${inbox.email}: ${e.message}`);
        store.log('inbox.error', { inbox: inbox.email, error: String(e.message).slice(0, 300) });
      }
    }
    // Triage anything new, including replies left over when the budget ran out.
    for (const r of store.replies({ status: 'new' }).reverse()) {
      try { await triage(r.id); result.triaged++; } catch (e) {
        result.errors.push(e.message);
        if (e.name === 'BudgetError') break;
      }
    }
    return result;
  }

  async function sendReply(rid, body) {
    const reply = store.reply(rid);
    if (!reply) throw new UserError(`No reply ${rid}`, 404);
    if (reply.status === 'sent') throw new UserError('Already answered');
    const text = String(body ?? reply.draft ?? '').trim();
    if (!text) throw new UserError('Nothing to send: write a reply first');
    const inbox = config.inboxes.find((i) => i.email === reply.inbox);
    if (!inbox) throw new UserError(`The inbox ${reply.inbox} is not configured`);
    const sender = store.sender();
    const lead = reply.lead_id && store.lead(reply.lead_id);
    const prior = lead ? store.messages(lead.id).filter((m) => m.message_id).map((m) => m.message_id) : [];
    const messageId = newMessageId(inbox.email);
    await mailer.send(inbox, {
      to: reply.from_email,
      subject: `Re: ${cleanSubject(reply.subject)}`,
      text: `${text}\n\n${[inbox.name || sender.name, [sender.title, sender.company].filter(Boolean).join(', ')].filter(Boolean).join('\n')}\n`,
      messageId, inReplyTo: reply.message_id, references: [...prior, reply.message_id],
    });
    store.updateReply(rid, { status: 'sent', draft: text, sent_message_id: messageId, handled_at: now() });
    store.log('reply.sent', { to: reply.from_email, auto: body === undefined && config.autoReply }, { campaignId: lead?.campaign_id, leadId: lead?.id });
    return store.reply(rid);
  }

  function dismissReply(rid) {
    if (!store.reply(rid)) throw new UserError(`No reply ${rid}`, 404);
    return store.updateReply(rid, { status: 'closed', handled_at: now() });
  }

  function unsubscribe(leadId, how = 'link') {
    const lead = store.lead(leadId);
    if (!lead) return false;
    store.suppress(lead.email, `unsubscribed (${how})`);
    store.cancelPending(lead.id);
    store.updateLead(lead.id, { status: 'unsubscribed' });
    store.log('lead.unsubscribed', { how }, { campaignId: lead.campaign_id, leadId: lead.id });
    return true;
  }

  // ------------------------------------------------------------ 7. autopilot
  // For campaigns with auto_leads_per_day set, keep the pipeline full: find a batch of new leads and
  // write their emails every so often until the day's target is reached. With auto_send the new
  // emails are queued straight away; without it they wait as drafts for someone to approve.
  let piloting = false, lastPilot = 0;
  async function autopilot(t = now()) {
    if (piloting) return { skipped: true };
    piloting = true;
    const done = [];
    try {
      for (const c of store.campaigns()) {
        if (c.status !== 'active' || !c.auto_leads_per_day) continue;
        const want = c.auto_leads_per_day - store.leadsAddedSince(c.id, t - DAY);
        if (want <= 0) continue;
        try {
          const found = await findLeads(c.id, Math.min(10, want));
          const ids = found.added.filter((l) => l.email).map((l) => l.id);
          const wrote = ids.length ? await writeEmails(c.id, { leadIds: ids }) : { written: 0 };
          if (c.auto_send && wrote.written) launch(c.id);
          done.push({ campaign: c.id, found: found.added.length, written: wrote.written, queued: !!(c.auto_send && wrote.written) });
          store.log('autopilot.ran', done.at(-1), { campaignId: c.id });
        } catch (e) {
          store.log('autopilot.failed', { error: String(e.message || e).slice(0, 300) }, { campaignId: c.id });
          if (e.name === 'BudgetError') break;
        }
      }
      return { autopilot: done };
    } finally { piloting = false; }
  }

  async function checkDomains(domains = inboxDomains(config.inboxes)) {
    return Promise.all(domains.map((d) => checkDomain(d, resolver ? { resolver } : undefined)));
  }

  // Inboxes are checked every few minutes, not every tick, to keep IMAP connections down.
  let lastPoll = 0;
  async function tick(t = now(), { force = false } = {}) {
    if (ticking) return { skipped: true };
    ticking = true;
    try {
      const sent = await sendDue(t);
      // Autopilot runs in the background: finding leads takes minutes and must not hold up sending.
      if (config.autopilotMinutes && t - lastPilot >= config.autopilotMinutes * 60000) {
        lastPilot = t;
        autopilot(t).catch((e) => store.log('autopilot.failed', { error: String(e.message || e).slice(0, 300) }));
      }
      if (!force && t - lastPoll < (config.pollMinutes ?? 5) * 60000) return sent;
      lastPoll = t;
      return { ...sent, ...(await pollReplies()) };
    } finally { ticking = false; }
  }

  // ------------------------------------------------------------ reads
  function campaignView(cid) {
    const c = needCampaign(cid);
    return { ...c, stats: store.campaignStats(cid) };
  }

  function leadView(lid) {
    const lead = store.lead(lid);
    if (!lead) throw new UserError(`No lead ${lid}`, 404);
    return { ...lead, messages: store.messages(lid), replies: store.repliesForLead(lid) };
  }

  function status() {
    return {
      profile: store.profile(),
      sender: store.sender(),
      stats: store.stats(),
      spend: { today: store.spendToday(), total: store.spendTotal(), daily_budget_usd: config.dailyBudgetUsd },
      inboxes: config.inboxes.map((i) => {
        const st = store.inboxState(i.email);
        return { email: i.email, name: i.name, daily_cap: inboxCap(i, st, now()), sent_24h: store.sentSince(now() - DAY, { inbox: i.email }) };
      }),
      sending_now: inSendWindow(now(), store.sender()),
      launch_problems: launchProblems(),
      auto_reply: config.autoReply,
      dry_run: config.dryRun,
      model: llm.model,
      llm: llm.backend || 'api',
    };
  }

  return {
    createAccount, findLeads, writeEmails, launch, pause, pauseAll, sendDue, pollReplies, ingest, triage,
    sendReply, dismissReply, unsubscribe, tick, campaignView, leadView, status, launchProblems, autopilot, checkDomains,
  };
}
