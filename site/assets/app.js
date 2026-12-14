// The autogtm dashboard: plain modules, no build step.
const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
/** Replaces the page content; accepts nested arrays and skips empty values. */
const render = (...kids) => view.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));

/** h('div.class#id', { attrs, onclick }, ...children) */
function h(tag, attrs, ...kids) {
  const [name, ...rest] = tag.split(/(?=[.#])/);
  const el = document.createElement(name || 'div');
  for (const r of rest) r[0] === '.' ? el.classList.add(r.slice(1)) : (el.id = r.slice(1));
  if (attrs !== undefined && attrs !== null && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}
const tag = (s) => h('span.tag.' + String(s).replace(/[^\w-]/g, ''), String(s).replace(/_/g, ' '));
const when = (t) => (t ? new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const money = (n) => `$${Number(n || 0).toFixed(2)}`;

async function api(method, path, body) {
  const res = await fetch('/api/v1' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401) { location.reload(); throw new Error('Signed out'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), bad ? 8000 : 3500);
}

/** Runs a slow call; shows a working note; follows a job id until it finishes. */
async function slow(label, fn, container) {
  const note = h('div.working', label);
  container.prepend(note);
  try {
    let r = await fn();
    while (r && r.job_id && r.status === 'running') {
      await new Promise((ok) => setTimeout(ok, 3000));
      const j = await api('GET', `/jobs/${r.job_id}`);
      if (j.status === 'failed') throw new Error(j.error);
      r = j.status === 'done' ? j.result : r;
    }
    return r;
  } finally { note.remove(); }
}

function button(label, fn, cls = '') {
  const b = h('button' + cls, { type: 'button' }, label);
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await fn(b); } catch (e) { toast(e.message, true); } finally { b.disabled = false; }
  });
  return b;
}

function field(label, name, value, { textarea, hint, type = 'text', placeholder } = {}) {
  return h('div', h('label', { for: 'f-' + name }, label, hint ? h('small', ' ' + hint) : null),
    textarea ? h('textarea', { id: 'f-' + name, name, placeholder, value: value ?? '' }) : h('input', { id: 'f-' + name, name, type, placeholder, value: value ?? '' }));
}
const formData = (form) => Object.fromEntries([...form.querySelectorAll('[name]')].map((i) => [i.name, i.value]));

// ------------------------------------------------------------ header
async function refreshHeader() {
  try {
    const a = await api('GET', '/account');
    $('#spend').textContent = `AI today ${money(a.spend.today.usd)} / ${money(a.spend.daily_budget_usd)}`;
    const n = a.stats.awaiting_you;
    $('#awaiting').hidden = !n; $('#awaiting').textContent = n;
    const banner = $('#banner');
    banner.hidden = !a.dry_run;
    banner.textContent = a.dry_run ? 'Dry run: emails are logged, not sent (AUTOGTM_DRY_RUN=on).' : '';
    return a;
  } catch { return null; }
}

// ------------------------------------------------------------ overview
async function home() {
  const [a, campaigns] = await Promise.all([api('GET', '/account'), api('GET', '/campaigns')]);
  if (!a.profile.summary) return onboarding();
  const s = a.stats;
  const setup = [
    ['Company researched', true],
    ['Sender name', !!a.sender.name],
    ['Postal address for the footer', !!a.sender.postal_address],
    ['Booking link for interested replies', !!a.sender.booking_url],
    ['A sending inbox', a.inboxes.length > 0],
  ];
  const newForm = h('form.panel.quiet', { hidden: true },
    h('h3', 'New campaign'),
    h('div.grid2', field('Name', 'name', ''), field('Job titles', 'titles', '', { placeholder: 'Founder, Head of Sales' })),
    field('Which companies', 'segment', '', { textarea: true, placeholder: 'Industry, size, situation, what makes them buy now' }),
    h('div.grid2', field('Geography', 'geography', ''), field('Company size', 'company_size', '')),
    field('Angle', 'angle', '', { hint: 'the pain or outcome to lead with' }),
    h('div.row', button('Create', async () => {
      const c = await api('POST', '/campaigns', formData(newForm));
      go(`/campaigns/${c.id}`);
    }, '.primary')));
  render(
    h('div.split', h('div', h('h1', a.profile.company_name || 'Your company'), h('p.muted', a.profile.summary)),
      h('a.mono', { href: a.profile.website, target: '_blank', rel: 'noopener' }, a.profile.website)),
    h('div.stats', [['sent', s.sent], ['sent 24h', s.sent_24h], ['replies', s.replies], ['interested', s.interested], ['waiting on you', s.awaiting_you], ['bounced', s.bounced]].map(([k, v]) => h('div.stat', h('b', v), h('span', k)))),
    a.launch_problems.length ? h('div.panel', h('h3', 'Before you can send'), h('ul.checklist', setup.map(([t, ok]) => h('li' + (ok ? '.done' : ''), t))), h('a.button', { href: '/settings' }, 'Open settings')) : null,
    h('div.split', h('h2', 'Campaigns'), button('New campaign', () => { newForm.hidden = !newForm.hidden; }, '.ghost')),
    newForm,
    campaigns.map((c) => h('div.campaign-card',
      h('div', h('a.title', { href: `/campaigns/${c.id}` }, c.name), ' ', tag(c.status), h('p.muted', c.segment)),
      h('div.mono.muted', `${c.stats.leads} leads · ${c.stats.sent} sent · ${c.stats.replied} replied · ${c.stats.interested} interested`))),
  );
}

function onboarding() {
  const input = h('input', { name: 'website', placeholder: 'yourcompany.com', autofocus: true });
  const box = h('div');
  const run = button('Research', async () => {
    if (!input.value.trim()) return input.focus();
    const r = await slow('Reading your website and working out who buys from you. About a minute.', () => api('POST', '/account', { website: input.value }), box);
    toast(`Found ${r.campaigns.length} target segments`);
    route();
  }, '.primary');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run.click(); });
  render(h('section.hero',
    h('h1', 'Outbound that researches, writes and follows up for you.'),
    h('p.muted', 'Start with your website. autogtm works out what you sell and who buys it, proposes three target segments, then finds prospects and writes each one a personal email. Nothing is sent until you approve it.'),
    h('div.row', input, run), box,
    h('div.steps', ['Research', 'Find buyers', 'Write', 'Approve', 'Send', 'Replies'].map((s, i) => h('div', h('b', `0${i + 1}`), s)))));
}

// ------------------------------------------------------------ campaign
async function campaign(id) {
  const { campaign: c, leads } = await api('GET', `/campaigns/${id}`);
  const box = h('div');
  const form = h('form.panel.quiet',
    h('div.grid2', field('Name', 'name', c.name), field('Job titles', 'titles', c.titles)),
    field('Which companies', 'segment', c.segment, { textarea: true }),
    h('div.grid2', field('Geography', 'geography', c.geography), field('Company size', 'company_size', c.company_size)),
    field('Angle', 'angle', c.angle, { hint: 'the pain or outcome to lead with' }),
    h('div.grid2', field('Emails per day', 'daily_limit', c.daily_limit, { type: 'number' }), field('Follow-up after (days)', 'followup_days', c.followup_days.join(', '), { hint: 'one number per follow-up' })),
    h('div.grid2', field('Autopilot: new leads a day', 'auto_leads_per_day', c.auto_leads_per_day || 0, { type: 'number', hint: '0 = off; runs while the campaign is active' }),
      h('div', h('label', { for: 'f-auto_send' }, 'Autopilot emails', h('small', ' send without review only once you trust the drafts')),
        h('select', { id: 'f-auto_send', name: 'auto_send' }, h('option', { value: '0', selected: !c.auto_send }, 'Wait for my approval'), h('option', { value: '1', selected: !!c.auto_send }, 'Send without review')))),
    h('div.row', button('Save targeting', async () => {
      const d = formData(form);
      await api('PATCH', `/campaigns/${id}`, { ...d, daily_limit: Number(d.daily_limit), auto_leads_per_day: Number(d.auto_leads_per_day), auto_send: d.auto_send === '1', followup_days: d.followup_days.split(/[,\s]+/).filter(Boolean).map(Number) });
      toast('Saved');
    })));
  const count = h('input.narrow', { type: 'number', value: 10, min: 1, max: 25, 'aria-label': 'How many leads' });
  const st = c.stats;
  const newLeads = leads.filter((l) => l.status === 'new').length;
  const actions = h('div.row',
    count,
    button('Find leads', async () => {
      const r = await slow(`Searching the web for ${count.value} prospects. This takes a few minutes.`, () => api('POST', `/campaigns/${id}/find-leads`, { count: Number(count.value) }), box);
      toast(`Added ${r.added.length} leads`); route();
    }),
    button(`Write emails${newLeads ? ` (${newLeads})` : ''}`, async () => {
      const r = await slow('Writing a personal email sequence for each new lead.', () => api('POST', `/campaigns/${id}/write-emails`), box);
      toast(`Wrote emails for ${r.written} leads`); route();
    }),
    c.status === 'active' && st.ready ? button(`Send to ${st.ready} new`, async () => {
      if (!confirm(`Add ${st.ready} new prospects to this running campaign?`)) return;
      const r = await api('POST', `/campaigns/${id}/start`); toast(`${r.queued} queued`); route();
    }, '.primary') : null,
    c.status === 'active'
      ? button('Pause', async () => { await api('POST', `/campaigns/${id}/pause`); route(); }, '.ghost.danger')
      : button(c.status === 'paused' ? 'Resume sending' : 'Approve and start sending', async () => {
        if (!confirm(`Send to ${st.ready} prospects from your inboxes? Emails go out gradually on weekdays during working hours.`)) return;
        const r = await api('POST', `/campaigns/${id}/start`); toast(`Started: ${r.queued} queued`); route();
      }, '.primary'));

  render(
    h('p', h('a', { href: '/' }, '← Campaigns')),
    h('div.split', h('h1', c.name), tag(c.status)),
    h('div.stats', [['leads', st.leads], ['ready', st.ready], ['contacted', st.contacted], ['replied', st.replied], ['interested', st.interested], ['bounced', st.bounced]].map(([k, v]) => h('div.stat', h('b', v), h('span', k)))),
    h('details', h('summary', 'Targeting'), form),
    h('h2', 'Leads'), actions, box,
    leads.length ? leadTable(leads) : h('p.muted', 'No leads yet. Find some: autogtm researches the web for companies that fit, and the right person at each.'),
  );
}

function leadTable(leads) {
  const body = h('tbody');
  for (const l of leads) {
    const detail = h('tr', { hidden: true }, h('td', { colspan: 5 }, leadDetail(l)));
    const row = h('tr.click',
      h('td', h('b', l.name), h('div.muted', l.title)),
      h('td', l.company, h('div.muted.mono', l.domain)),
      h('td.mono', l.email || '—', l.email_source === 'guessed' ? [' ', tag('guessed')] : null, l.email_check === 'valid' ? [' ', tag('verified')] : l.email_check === 'catch_all' ? [' ', tag('catch-all')] : null, l.country === 'CA' ? [' ', tag('CASL')] : null),
      h('td', l.hook),
      h('td', tag(l.status)));
    row.addEventListener('click', () => { detail.hidden = !detail.hidden; });
    body.append(row, detail);
  }
  return h('table', h('thead', h('tr', h('th', 'Person'), h('th', 'Company'), h('th', 'Email'), h('th', 'Why now'), h('th', 'Status'))), body);
}

function leadDetail(l) {
  const box = h('div');
  for (const e of l.emails) {
    const editable = ['draft', 'pending', 'scheduled'].includes(e.status);
    const subject = h('input', { value: e.subject });
    const text = h('textarea', { value: e.body });
    const block = h('div.email',
      h('div.meta', `Email ${e.step + 1} · `, tag(e.status), e.sent_at ? ` · sent ${when(e.sent_at)}` : ''),
      editable
        ? h('div.stack', e.step === 0 ? subject : null, text, h('div.row', button('Save', async () => { await api('PATCH', `/emails/${e.id}`, { subject: e.step === 0 ? subject.value : undefined, body: text.value }); toast('Saved'); }, '.ghost')))
        : [e.subject ? h('div.subject', e.subject) : null, e.body]);
    box.append(block);
  }
  if (!l.emails.length) box.append(h('p.muted', l.email ? 'No emails written yet.' : 'No email address found, so this lead is skipped.'));
  if (!['excluded', 'bounced', 'unsubscribed'].includes(l.status)) box.append(h('div.row', button('Exclude this lead', async () => { await api('POST', `/leads/${l.id}/exclude`); route(); }, '.ghost.danger')));
  return box;
}

// ------------------------------------------------------------ replies
async function replies() {
  const list = await api('GET', '/replies');
  const waiting = list.filter((r) => ['drafted', 'needs_review', 'new'].includes(r.status));
  const rest = list.filter((r) => !waiting.includes(r));
  const card = (r) => {
    const draft = h('textarea', { value: r.draft || '' });
    const open = ['drafted', 'needs_review', 'new'].includes(r.status);
    return h('div.panel' + (open ? '' : '.quiet'),
      h('div.split', h('div', h('b', r.lead ? `${r.lead.name}, ${r.lead.title} at ${r.lead.company}` : r.from_email), h('div.muted.mono', `${r.from_email} · ${when(r.received_at)}`)),
        h('div.row', r.intent ? tag(r.intent) : null, tag(r.status))),
      r.summary ? h('p', h('b', r.summary)) : null,
      h('div.email', r.subject ? h('div.subject', r.subject) : null, r.body),
      open ? h('div.stack', h('label', 'Your answer'), draft, h('div.row',
        button('Send', async () => { await api('POST', `/replies/${r.id}/send`, { body: draft.value }); toast('Sent'); route(); }, '.primary'),
        button('Close without answering', async () => { await api('POST', `/replies/${r.id}/dismiss`); route(); }, '.ghost'))) : (r.status === 'sent' ? h('div.email', h('div.meta', 'You answered'), r.draft) : null));
  };
  render(
    h('h1', 'Replies'),
    h('p.muted', 'Every reply is read and sorted. Opt-outs and "no thanks" are honoured automatically. Interested people and questions get a drafted answer for you to check and send.'),
    h('h2', `Waiting on you (${waiting.length})`), waiting.length ? waiting.map(card) : h('p.muted', 'Nothing waiting.'),
    rest.length ? [h('h2', 'Handled'), rest.map(card)] : null);
}

// ------------------------------------------------------------ activity
const EVENT_TEXT = {
  'email.sent': (d) => `Sent email ${d.step + 1} to ${d.to}`, 'email.failed': (d) => `Send failed: ${d.error}`, 'email.bounced': (d) => `Bounced: ${d.email}`,
  'reply.received': (d) => `Reply from ${d.from}`, 'reply.triaged': (d) => `Reply sorted as ${String(d.intent).replace(/_/g, ' ')}`, 'reply.sent': (d) => `Answered ${d.to}${d.auto ? ' (automatically)' : ''}`,
  'leads.found': (d) => `Found ${d.added} leads`, 'emails.written': (d) => `Wrote emails for ${d.written} leads`, 'campaign.launched': (d) => `Campaign started, ${d.queued} queued`,
  'campaign.paused': () => 'Campaign paused', 'campaign.auto_paused': (d) => `Campaign paused automatically: ${d.reason}`, 'lead.unsubscribed': () => 'Someone unsubscribed',
  'account.researched': (d) => `Researched ${d.website}`, 'campaign.created': (d) => `Campaign created: ${d.name}`, 'inbox.error': (d) => `Inbox ${d.inbox}: ${d.error}`,
};
async function activity() {
  const r = await api('GET', '/results');
  render(h('h1', 'Activity'),
    h('table', h('thead', h('tr', h('th', 'When'), h('th', 'What'))), h('tbody', r.activity.map((e) => h('tr', h('td.mono', when(e.at)), h('td', (EVENT_TEXT[e.kind] || (() => e.kind))(e.data)))))));
}

// ------------------------------------------------------------ settings
async function settings() {
  const [a, blacklist] = await Promise.all([api('GET', '/account'), api('GET', '/blacklist')]);
  const s = a.sender;
  const form = h('form.panel',
    h('h3', 'Sender'),
    h('p.muted', 'Shown in every email\'s signature and footer.'),
    h('div.grid2', field('Name', 'name', s.name), field('Title', 'title', s.title)),
    h('div.grid2', field('Company', 'company', s.company), field('Booking link', 'booking_url', s.booking_url, { placeholder: 'https://cal.com/you/intro' })),
    field('Postal address', 'postal_address', s.postal_address, { hint: 'required in cold email by CAN-SPAM and CASL' }),
    h('div.grid2', field('Time zone', 'timezone', s.timezone || 'America/Toronto'), h('div.grid2', field('Send from (hour)', 'start_hour', s.start_hour ?? 9, { type: 'number' }), field('Until (hour)', 'end_hour', s.end_hour ?? 17, { type: 'number' }))),
  );
  form.append(h('div.row', button('Save', async () => {
    const d = formData(form);
    await api('PATCH', '/account', { ...d, start_hour: Number(d.start_hour), end_hour: Number(d.end_hour) });
    toast('Saved'); refreshHeader();
  }, '.primary')));
  const block = h('input', { placeholder: 'name@company.com or company.com' });
  const domainsBox = h('div');
  if (a.inboxes.length) api('GET', '/domains').then((ds) => domainsBox.replaceChildren(h('h4', 'Domain setup'), h('table', h('tbody', ds.flatMap((d) =>
    d.checks.map((c, i) => h('tr', h('td.mono', i ? '' : d.domain), h('td', c.ok ? '✓ ' : '✗ ', c.name), h('td', { class: c.ok ? 'muted' : 'warn' }, c.detail)))))))).catch(() => {});
  render(
    h('h1', 'Settings'), form,
    h('div.panel.quiet', h('h3', 'Sending inboxes'),
      a.inboxes.length ? h('table', h('tbody', a.inboxes.map((i) => h('tr', h('td.mono', i.email), h('td', `${i.sent_24h} sent in 24h`), h('td', `today's limit ${i.daily_cap} (new inboxes ramp up slowly)`)))))
        : h('p.warn', 'No inboxes yet. Set AUTOGTM_INBOXES on the server.'),
      h('p.muted', a.sending_now ? 'Inside the sending window now.' : 'Outside the sending window: emails wait for weekday working hours.'),
      domainsBox),
    h('div.panel.quiet', h('h3', 'Do not contact'),
      h('div.row', block, button('Add', async () => { await api('PATCH', '/account', { blacklist_add: [block.value] }); route(); })),
      h('table', h('tbody', blacklist.slice(0, 200).map((b) => h('tr', h('td.mono', b.value), h('td.muted', b.reason), h('td', when(b.created_at))))))),
    h('div.panel.quiet', h('h3', 'AI spend'),
      h('dl.kv', h('dt', 'Today'), h('dd', `${money(a.spend.today.usd)} of ${money(a.spend.daily_budget_usd)} (${a.spend.today.searches} web searches)`), h('dt', 'All time'), h('dd', money(a.spend.total.usd)), h('dt', 'Model'), h('dd', h('span.mono', a.model), a.llm === 'claude-code' ? ' through Claude Code on a subscription (amounts are what the API would charge; the subscription pays)' : ' through the Claude API'))),
    h('div.panel.quiet', h('h3', 'Use from Claude'),
      h('p', 'Add autogtm to Claude Code as an MCP server:'),
      h('pre.email.mono', `claude mcp add --transport http autogtm ${location.origin}/mcp --header "Authorization: Bearer $AUTOGTM_API_KEY"`),
      h('p.muted', 'REST API: ', h('a', { href: '/api/v1/openapi.json' }, '/api/v1/openapi.json'))),
  );
}

// ------------------------------------------------------------ router
function go(path) { history.pushState({}, '', path); route(); }
async function route() {
  const p = location.pathname;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === (p.startsWith('/campaigns') ? '/' : p)));
  try {
    const m = p.match(/^\/campaigns\/([\w-]+)/);
    if (m) await campaign(m[1]);
    else if (p === '/replies') await replies();
    else if (p === '/activity') await activity();
    else if (p === '/settings') await settings();
    else await home();
  } catch (e) { render(h('p.error', e.message)); }
  refreshHeader();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]');
  if (!a || a.target || e.metaKey || e.ctrlKey || a.getAttribute('href').startsWith('/api/')) return;
  e.preventDefault(); go(a.getAttribute('href'));
});
window.addEventListener('popstate', route);
$('#pause-all').addEventListener('click', async () => {
  if (!confirm('Pause every campaign? Nothing more is sent until you resume.')) return;
  try { await api('POST', '/pause-all'); toast('Everything paused'); route(); } catch (e) { toast(e.message, true); }
});
route();
setInterval(refreshHeader, 60000);
