// Configuration comes from the environment, so one image runs anywhere.
// Secrets (API keys, inbox passwords) never touch the database.
import { createHash } from 'node:crypto';

export const DEFAULT_MODEL = 'claude-opus-5-5';

/**
 * Inboxes are given as JSON: [{"email":"sam@outbound.example.com","password":"app password","name":"Sam Lee"}].
 * Host settings default to Google Workspace (smtp.gmail.com:465, imap.gmail.com:993).
 */
export function parseInboxes(raw) {
  if (!raw) return [];
  let list;
  try { list = JSON.parse(raw); } catch { throw new Error('AUTOGTM_INBOXES must be JSON: [{"email":"you@domain.com","password":"app password"}]'); }
  if (!Array.isArray(list)) throw new Error('AUTOGTM_INBOXES must be a JSON array');
  return list.map((i) => {
    if (!i || !i.email || !i.password) throw new Error('Each inbox needs email and password');
    return {
      email: String(i.email).trim().toLowerCase(),
      name: i.name || '',
      user: i.user || i.email,
      password: String(i.password),
      smtpHost: i.smtpHost || 'smtp.gmail.com',
      smtpPort: Number(i.smtpPort || 465),
      imapHost: i.imapHost || 'imap.gmail.com',
      imapPort: Number(i.imapPort || 993),
      dailyCap: Number(i.dailyCap || 25),
      rampDays: Number(i.rampDays || 3),
    };
  });
}

const on = (v, dflt) => (v === undefined || v === '' ? dflt : ['1', 'on', 'true', 'yes'].includes(String(v).toLowerCase()));

export function loadConfig(env = process.env) {
  const port = Number(env.PORT || env.AUTOGTM_PORT || 8080);
  const apiKey = env.AUTOGTM_API_KEY || '';
  return {
    dataDir: env.AUTOGTM_DATA || './autogtm-data',
    port,
    host: env.AUTOGTM_HOST || '127.0.0.1',
    baseUrl: (env.AUTOGTM_BASE_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    apiKey,
    // Signs unsubscribe links and session cookies. Derived from the API key unless set.
    secret: env.AUTOGTM_SECRET || (apiKey ? createHash('sha256').update('autogtm:' + apiKey).digest('hex') : ''),
    model: env.AUTOGTM_MODEL || DEFAULT_MODEL,
    // How to reach Claude: 'api' (ANTHROPIC_API_KEY, billed per call) or 'claude-code' (runs `claude -p`,
    // signed in with a subscription token from `claude setup-token`). Default: the API if a key is set.
    llm: env.AUTOGTM_LLM || (env.ANTHROPIC_API_KEY ? 'api' : env.CLAUDE_CODE_OAUTH_TOKEN ? 'claude-code' : 'api'),
    claudeBin: env.AUTOGTM_CLAUDE_BIN || 'claude',
    dailyBudgetUsd: Number(env.AUTOGTM_DAILY_BUDGET_USD || 5),
    inboxes: parseInboxes(env.AUTOGTM_INBOXES),
    autoReply: on(env.AUTOGTM_AUTO_REPLY, false),
    guessEmails: on(env.AUTOGTM_GUESS_EMAILS, true),
    // Email verification (strongly recommended before real sending): AUTOGTM_VERIFIER=millionverifier.
    verifier: env.AUTOGTM_VERIFIER || '',
    verifierKey: env.AUTOGTM_VERIFIER_KEY || '',
    // Send to guessed addresses that can't be confirmed because the domain accepts everything (catch-all).
    sendCatchAll: on(env.AUTOGTM_SEND_CATCH_ALL, false),
    // Email finder for addresses that aren't published: AUTOGTM_FINDER=icypeas.
    finder: env.AUTOGTM_FINDER || '',
    finderKey: env.AUTOGTM_FINDER_KEY || '',
    // CASL: Canadian prospects only at addresses they published themselves. Turn off only with legal advice.
    casl: on(env.AUTOGTM_CASL, true),
    dryRun: on(env.AUTOGTM_DRY_RUN, false),
    worker: on(env.AUTOGTM_WORKER, true),
    tickSeconds: Number(env.AUTOGTM_TICK_SECONDS || 60),
    // Campaigns pause themselves when more than this share of contacted prospects bounce.
    maxBouncePct: Number(env.AUTOGTM_MAX_BOUNCE_PCT || 3),
    // How often autopilot tops up campaigns that have auto_leads_per_day set. 0 turns it off.
    autopilotMinutes: Number(env.AUTOGTM_AUTOPILOT_MINUTES ?? 30),
    minGapMinutes: Number(env.AUTOGTM_MIN_GAP_MINUTES || 4),
    pollMinutes: Number(env.AUTOGTM_POLL_MINUTES || 5),
    // Behind a proxy (Fly: fly-client-ip), the header that carries the real client address, for login rate limits.
    clientIpHeader: (env.AUTOGTM_CLIENT_IP_HEADER || '').toLowerCase(),
  };
}
