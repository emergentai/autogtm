// HTTP server: the dashboard, the REST API, the MCP endpoint, unsubscribe links, and the
// background worker that sends email and reads replies.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Store } from './store.js';
import { createLLM } from './llm.js';
import { createClaudeCodeLLM } from './llm-claude-code.js';
import { createVerifier, createFinder } from './verify.js';
import { createMailer, createDryRunMailer, readUnsubscribeToken } from './mailer.js';
import { createAgent, UserError } from './agent.js';
import { createJobs } from './jobs.js';
import { createOps, handleRpc } from './mcp.js';
import { openapi } from './openapi.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, '..', 'site');
export const VERSION = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version;
const SESSION_DAYS = 30;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function send(res, status, body, headers = {}) {
  const isText = typeof body === 'string';
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': isText ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(isText ? body : JSON.stringify(body));
}

async function readBody(req, limit = 1 << 20) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new UserError('Request too large', 413);
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new UserError('Body must be JSON'); }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="/assets/style.css"></head><body class="plain"><main class="narrow">${body}</main></body></html>`;
}

/** Builds everything from config; tests pass fakes for llm, mailer and fetch. */
export function createApp(config, overrides = {}) {
  if (!config.secret) config.secret = 'local-dev-secret';
  const store = overrides.store || Store.open(config.dataDir);
  if (!['api', 'claude-code'].includes(config.llm)) throw new Error(`AUTOGTM_LLM must be api or claude-code, not ${config.llm}`);
  const llm = overrides.llm || (config.llm === 'claude-code'
    ? createClaudeCodeLLM({ model: config.model, store, dailyBudgetUsd: config.dailyBudgetUsd, bin: config.claudeBin })
    : createLLM({ model: config.model, store, dailyBudgetUsd: config.dailyBudgetUsd }));
  const mailer = overrides.mailer || (config.dryRun ? createDryRunMailer() : createMailer());
  const verifier = overrides.verifier !== undefined ? overrides.verifier : createVerifier({ provider: config.verifier, key: config.verifierKey });
  const finder = overrides.finder !== undefined ? overrides.finder : createFinder({ provider: config.finder, key: config.finderKey });
  if (finder && !verifier) throw new Error('AUTOGTM_FINDER needs AUTOGTM_VERIFIER too: found addresses are re-checked before sending');
  const agent = createAgent({ store, llm, mailer, config, verifier, finder, fetchImpl: overrides.fetchImpl, resolver: overrides.resolver, lookup: overrides.lookup, random: overrides.random });
  const jobs = createJobs();
  const ops = createOps({ agent, store, jobs, waitMs: overrides.waitMs ?? 45000 });

  // ------------------------------------------------------------ auth
  const sign = (v) => createHmac('sha256', config.secret).update(v).digest('base64url');
  const sessionToken = () => { const exp = String(Date.now() + SESSION_DAYS * 86400000); return `${exp}.${sign('session:' + exp)}`; };
  const safeEq = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  function validSession(tok) {
    const [exp, sig] = String(tok || '').split('.');
    return !!exp && !!sig && Number(exp) > Date.now() && safeEq(sig, sign('session:' + exp));
  }
  const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  function authed(req) {
    if (!config.apiKey) return true; // local use without a key (the server refuses to listen publicly without one)
    const h = String(req.headers.authorization || '');
    if (h.startsWith('Bearer ') && safeEq(h.slice(7).trim(), config.apiKey)) return true;
    return validSession(cookies(req).autogtm_session);
  }
  const secureCookie = config.baseUrl.startsWith('https://') ? '; Secure' : '';
  const failures = new Map();
  function tooManyFailures(ip) {
    const f = failures.get(ip);
    return f && f.count >= 10 && Date.now() - f.at < 15 * 60000;
  }
  function noteFailure(ip) {
    const f = failures.get(ip) || { count: 0, at: Date.now() };
    if (Date.now() - f.at > 15 * 60000) { f.count = 0; f.at = Date.now(); }
    f.count++;
    failures.set(ip, f);
  }

  // ------------------------------------------------------------ REST routes -> ops
  const routes = [
    ['GET', /^\/api\/v1\/account$/, () => ops.get_account()],
    ['POST', /^\/api\/v1\/account$/, (b) => ops.create_account(b)],
    ['PATCH', /^\/api\/v1\/account$/, (b) => ops.update_account(b)],
    ['GET', /^\/api\/v1\/campaigns$/, () => ops.list_campaigns()],
    ['POST', /^\/api\/v1\/campaigns$/, (b) => ops.create_campaign(b)],
    ['GET', /^\/api\/v1\/campaigns\/([\w-]+)$/, (b, [id]) => ops.get_messaging({ campaign_id: id, limit: 500 })],
    ['PATCH', /^\/api\/v1\/campaigns\/([\w-]+)$/, (b, [id]) => ops.update_campaign({ ...b, campaign_id: id })],
    ['POST', /^\/api\/v1\/campaigns\/([\w-]+)\/find-leads$/, (b, [id]) => ops.find_leads({ campaign_id: id, count: b.count })],
    ['POST', /^\/api\/v1\/campaigns\/([\w-]+)\/write-emails$/, (b, [id]) => ops.write_emails({ campaign_id: id })],
    ['POST', /^\/api\/v1\/campaigns\/([\w-]+)\/start$/, (b, [id]) => ops.start_campaign({ campaign_id: id })],
    ['POST', /^\/api\/v1\/campaigns\/([\w-]+)\/pause$/, (b, [id]) => ops.pause_campaign({ campaign_id: id })],
    ['POST', /^\/api\/v1\/pause-all$/, () => ops.pause_campaign({ all: true })],
    ['GET', /^\/api\/v1\/results$/, (b, m, q) => ops.get_results({ campaign_id: q.get('campaign_id') || undefined })],
    ['GET', /^\/api\/v1\/leads\/([\w-]+)$/, (b, [id]) => agent.leadView(id)],
    ['POST', /^\/api\/v1\/leads\/([\w-]+)\/exclude$/, (b, [id]) => ops.exclude_lead({ lead_id: id })],
    ['PATCH', /^\/api\/v1\/emails\/([\w-]+)$/, (b, [id]) => ops.edit_email({ ...b, message_id: id })],
    ['GET', /^\/api\/v1\/replies$/, (b, m, q) => ops.list_replies({ status: q.get('status') || undefined })],
    ['POST', /^\/api\/v1\/replies\/([\w-]+)\/send$/, (b, [id]) => ops.send_reply({ reply_id: id, body: b.body })],
    ['POST', /^\/api\/v1\/replies\/([\w-]+)\/dismiss$/, (b, [id]) => agent.dismissReply(id)],
    ['GET', /^\/api\/v1\/blacklist$/, () => store.suppressions()],
    ['GET', /^\/api\/v1\/jobs$/, () => jobs.list()],
    ['GET', /^\/api\/v1\/jobs\/([\w-]+)$/, (b, [id]) => ops.get_job({ job_id: id })],
    ['POST', /^\/api\/v1\/tick$/, () => agent.tick(undefined, { force: true })],
    ['GET', /^\/api\/v1\/domains$/, () => ops.check_domains()],
    ['POST', /^\/api\/v1\/autopilot$/, () => ops.run_autopilot()],
  ];

  async function api(req, res, url) {
    const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
    if (!route) return send(res, 404, { error: 'Not found' });
    const body = ['POST', 'PATCH'].includes(req.method) ? await readJson(req) : {};
    const out = await route[2](body, url.pathname.match(route[1]).slice(1), url.searchParams);
    send(res, 200, out ?? { ok: true });
  }

  function staticFile(res, rel) {
    const file = path.join(SITE, rel);
    if (!file.startsWith(SITE + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
    return true;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;
    const ip = String((config.clientIpHeader && req.headers[config.clientIpHeader]) || req.socket.remoteAddress || '');
    try {
      if (p === '/healthz') return send(res, 200, { ok: true, version: VERSION });

      // Unsubscribe: GET shows a button (mail scanners prefetch links), POST does it (one-click from mail apps too).
      const u = p.match(/^\/u\/([\w.-]+)$/);
      if (u) {
        const leadId = readUnsubscribeToken(u[1], config.secret);
        if (!leadId) return send(res, 404, page('Link not valid', '<h1>This link is not valid.</h1><p>Reply to the email with "unsubscribe" and you won\'t hear from us again.</p>'));
        if (req.method === 'POST') {
          await readBody(req, 4096).catch(() => '');
          agent.unsubscribe(leadId, 'link');
          return send(res, 200, page('Unsubscribed', '<h1>You\'re unsubscribed.</h1><p>You won\'t get any more emails from us. Sorry for the bother.</p>'));
        }
        return send(res, 200, page('Unsubscribe', `<h1>Unsubscribe?</h1><p>Stop all further emails to this address.</p><form method="post"><button type="submit">Unsubscribe</button></form>`));
      }

      if (p === '/mcp') {
        if (!authed(req)) return send(res, 401, { error: 'Unauthorized' }, { 'www-authenticate': 'Bearer' });
        if (req.method !== 'POST') return send(res, 405, { error: 'POST JSON-RPC messages to /mcp' }, { allow: 'POST' });
        const msg = await readJson(req);
        if (Array.isArray(msg)) {
          const out = (await Promise.all(msg.map((m) => handleRpc(ops, m, { version: VERSION })))).filter(Boolean);
          return out.length ? send(res, 200, out) : (res.writeHead(202), res.end());
        }
        const out = await handleRpc(ops, msg, { version: VERSION });
        return out ? send(res, 200, out) : (res.writeHead(202), res.end());
      }

      if (p === '/login' && req.method === 'POST') {
        if (tooManyFailures(ip)) return send(res, 429, page('Too many attempts', '<h1>Too many attempts.</h1><p>Try again in 15 minutes.</p>'));
        const key = new URLSearchParams(await readBody(req, 8192)).get('key') || '';
        if (!config.apiKey || !safeEq(key, config.apiKey)) { noteFailure(ip); return send(res, 303, '', { location: '/?error=1' }); }
        return send(res, 303, '', { location: '/', 'set-cookie': `autogtm_session=${sessionToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secureCookie}` });
      }
      if (p === '/logout' && req.method === 'POST') return send(res, 303, '', { location: '/', 'set-cookie': `autogtm_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookie}` });

      if (p === '/api/v1/openapi.json') return send(res, 200, openapi(config.baseUrl, VERSION));
      if (p.startsWith('/api/')) {
        if (!authed(req)) return send(res, 401, { error: 'Unauthorized: send Authorization: Bearer <AUTOGTM_API_KEY>' });
        // Browser requests that change state must come from our own pages.
        if (req.method !== 'GET' && !req.headers.authorization) {
          const origin = req.headers.origin;
          if (origin && origin !== new URL(config.baseUrl).origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return send(res, 403, { error: 'Cross-site request refused' });
        }
        return await api(req, res, url);
      }

      if (p.startsWith('/assets/') && staticFile(res, p.slice(1))) return;
      if (req.method === 'GET' && (p === '/' || /^\/(campaigns|replies|settings|activity)(\/.*)?$/.test(p))) {
        return staticFile(res, authed(req) ? 'index.html' : 'login.html') || send(res, 500, 'Missing site files');
      }
      return send(res, 404, page('Not found', '<h1>Not found</h1>'));
    } catch (e) {
      const status = e.status || (e.name === 'BudgetError' ? 429 : 500);
      if (status >= 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: status >= 500 ? `Something went wrong: ${e.message}` : e.message });
    }
  }

  let timer = null;
  function startWorker() {
    if (timer) return;
    const run = () => agent.tick().catch((e) => console.error('worker:', e.message));
    timer = setInterval(run, config.tickSeconds * 1000);
    timer.unref?.();
    setTimeout(run, 2000).unref?.();
  }

  return {
    store, agent, ops, jobs, handle, startWorker,
    stopWorker() { clearInterval(timer); timer = null; },
    close() { clearInterval(timer); mailer.close?.(); store.close(); },
  };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export function serve(config, overrides) {
  if (!config.apiKey && !LOOPBACK.has(config.host)) throw new Error('Set AUTOGTM_API_KEY before serving on a public address');
  const app = createApp(config, overrides);
  const server = http.createServer(app.handle);
  server.requestTimeout = 0; // MCP and research calls can take a while
  server.listen(config.port, config.host, () => console.log(`autogtm ${VERSION} on ${config.baseUrl} (listening ${config.host}:${config.port})${config.dryRun ? ' [dry run: nothing is sent]' : ''}`));
  if (config.worker) app.startWorker();
  const stop = () => { server.close(); app.close(); process.exit(0); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  return { server, app };
}
