import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setupApp } from './helpers.js';
import { unsubscribeToken } from '../src/mailer.js';
import { TOOLS } from '../src/mcp.js';

let ctx, server, base;
before(async () => {
  ctx = setupApp();
  server = http.createServer(ctx.app.handle);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); ctx.app.close(); });

const auth = { authorization: 'Bearer test-key' };
async function call(method, path, body, headers = auth) {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}
const rpc = (msg, headers = auth) => call('POST', '/mcp', { jsonrpc: '2.0', ...msg }, headers);

test('health check is public', async () => {
  const r = await call('GET', '/healthz', null, {});
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
});

test('the API and MCP need the key', async () => {
  assert.equal((await call('GET', '/api/v1/account', null, {})).status, 401);
  assert.equal((await call('GET', '/api/v1/account', null, { authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await rpc({ id: 1, method: 'tools/list' }, {})).status, 401);
  assert.equal((await call('GET', '/api/v1/account')).status, 200);
});

test('the dashboard shows sign-in until you sign in with the key', async () => {
  const page = await call('GET', '/', null, {});
  assert.match(page.text, /Sign in/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);

  const bad = await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: 'nope' }) });
  assert.equal(bad.headers.get('location'), '/?error=1');

  const ok = await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: 'test-key' }) });
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /autogtm_session=.+; Path=\/; HttpOnly; SameSite=Lax/);
  assert.match(cookie, /Secure/, 'https base URL means secure cookies');
  const session = { cookie: cookie.split(';')[0] };
  assert.match((await call('GET', '/', null, session)).text, /id="view"/);
  assert.equal((await call('GET', '/api/v1/account', null, session)).status, 200);
  // A forged session is refused.
  assert.equal((await call('GET', '/api/v1/account', null, { cookie: 'autogtm_session=9999999999999.abc' })).status, 401);
  // A cookie-authenticated write from another site is refused.
  assert.equal((await call('POST', '/api/v1/pause-all', {}, { ...session, origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/v1/pause-all', {}, { ...session, origin: 'https://gtm.acme.test' })).status, 200);
});

test('static assets are served and path traversal is not', async () => {
  const css = await call('GET', '/assets/style.css', null, {});
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.equal((await call('GET', '/assets/../../package.json', null, {})).status, 404);
  assert.equal((await call('GET', '/assets/%2e%2e/%2e%2e/package.json', null, {})).status, 404);
});

test('MCP: initialize, list tools, call a tool, handle errors', async () => {
  const init = await rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal(init.json.result.serverInfo.name, 'autogtm');
  assert.equal(init.json.result.protocolVersion, '2025-06-18');
  assert.match(init.json.result.instructions, /explicit go-ahead/);
  assert.equal((await rpc({ method: 'notifications/initialized' })).status, 202);

  const list = await rpc({ id: 2, method: 'tools/list' });
  assert.deepEqual(list.json.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  for (const name of ['create_account', 'get_messaging', 'update_account', 'start_campaign', 'pause_campaign', 'get_results', 'list_replies']) assert.ok(TOOLS.some((t) => t.name === name), name);

  const created = await rpc({ id: 3, method: 'tools/call', params: { name: 'create_account', arguments: { website: 'acme.test' } } });
  const out = JSON.parse(created.json.result.content[0].text);
  assert.equal(out.campaigns.length, 3);

  const bad = await rpc({ id: 4, method: 'tools/call', params: { name: 'start_campaign', arguments: { campaign_id: 'cmp_nope' } } });
  assert.equal(bad.json.result.isError, true);
  assert.match(bad.json.result.content[0].text, /No campaign/);

  assert.equal((await rpc({ id: 5, method: 'nope' })).json.error.code, -32601);
  assert.equal((await rpc({ id: 6, method: 'tools/call', params: { name: 'nope' } })).json.error.code, -32602);
  assert.equal((await call('GET', '/mcp')).status, 405);
});

test('REST: the whole flow, from research to a sent reply', async () => {
  const camps = (await call('GET', '/api/v1/campaigns')).json;
  const cid = camps[0].id;
  assert.equal((await call('PATCH', '/api/v1/account', { name: 'Robin Park', postal_address: '1 King St W, Toronto', booking_url: 'https://cal.example', timezone: 'America/Toronto', blacklist_add: ['competitor.com'] })).status, 200);
  assert.equal((await call('PATCH', '/api/v1/account', { timezone: 'Mars/Base' })).status, 400);

  const found = await call('POST', `/api/v1/campaigns/${cid}/find-leads`, { count: 5 });
  assert.equal(found.status, 200);
  assert.ok(found.json.added.length >= 2);
  const wrote = await call('POST', `/api/v1/campaigns/${cid}/write-emails`);
  assert.equal(wrote.json.written, 3);

  const view = (await call('GET', `/api/v1/campaigns/${cid}`)).json;
  const lead = view.leads.find((l) => l.emails.length);
  const edited = await call('PATCH', `/api/v1/emails/${lead.emails[0].id}`, { subject: 'a better subject' });
  assert.equal(edited.json.subject, 'a better subject');

  const started = await call('POST', `/api/v1/campaigns/${cid}/start`);
  assert.equal(started.status, 200);
  assert.equal(started.json.campaign.status, 'active');

  const leadView = (await call('GET', `/api/v1/leads/${lead.id}`)).json;
  assert.equal(leadView.messages.length, 3);

  const results = (await call('GET', '/api/v1/results')).json;
  assert.ok(results.activity.some((e) => e.kind === 'campaign.launched'));

  const excluded = await call('POST', `/api/v1/leads/${lead.id}/exclude`);
  assert.equal(excluded.json.status, 'excluded');
  assert.equal((await call('GET', '/api/v1/blacklist')).json[0].value, 'competitor.com');
  assert.equal((await call('POST', `/api/v1/campaigns/${cid}/pause`)).json.status, 'paused');
  assert.equal((await call('GET', '/api/v1/nope')).status, 404);
  assert.equal((await fetch(base + '/api/v1/campaigns', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{not json' })).status, 400);
});

test('slow work returns a job id, which can be followed', async () => {
  const slow = setupApp({ waitMs: 1 });
  slow.llm.research = async () => { await new Promise((r) => setTimeout(r, 50)); return { leads: [] }; };
  slow.store.setProfile({ summary: 'x' });
  const c = slow.store.createCampaign({ name: 'c', segment: 's' });
  const r = await slow.app.ops.find_leads({ campaign_id: c.id, count: 1 });
  assert.equal(r.status, 'running');
  await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(slow.app.ops.get_job({ job_id: r.job_id }).status, 'done');
  slow.app.close();
});

test('unsubscribe links: GET asks, POST confirms, tampered links fail', async () => {
  const c = ctx.store.campaigns()[0];
  const lead = ctx.store.addLead(c.id, { company: 'U', domain: 'u.io', first_name: 'U', email: 'u@u.io' });
  const tok = unsubscribeToken(lead.id, 'test-secret');
  const ask = await call('GET', `/u/${tok}`, null, {});
  assert.match(ask.text, /<form method="post">/);
  assert.equal(ctx.store.isSuppressed('u@u.io'), false, 'a GET (mail scanner prefetch) does nothing');
  const done = await fetch(`${base}/u/${tok}`, { method: 'POST', body: 'List-Unsubscribe=One-Click' });
  assert.match(await done.text(), /unsubscribed/);
  assert.ok(ctx.store.isSuppressed('u@u.io'));
  assert.equal((await call('GET', `/u/${tok.slice(0, -2)}xx`, null, {})).status, 404);
});

test('openapi describes the API', async () => {
  const r = await call('GET', '/api/v1/openapi.json', null, {});
  assert.equal(r.json.openapi, '3.1.0');
  assert.ok(r.json.paths['/campaigns/{id}/start']);
});

test('login is rate limited', async () => {
  for (let i = 0; i < 10; i++) await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: 'x' }) });
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: 'test-key' }) });
  assert.equal(r.status, 429);
});
