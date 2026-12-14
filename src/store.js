// Everything autogtm knows lives in one SQLite file: your company profile,
// campaigns, leads, every email sent and received, opt-outs and spend.
// Back it up with `cp`.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, segment TEXT NOT NULL DEFAULT '', titles TEXT NOT NULL DEFAULT '',
  geography TEXT NOT NULL DEFAULT '', company_size TEXT NOT NULL DEFAULT '', angle TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft', daily_limit INTEGER NOT NULL DEFAULT 20,
  followup_days TEXT NOT NULL DEFAULT '[3,5]', auto_leads_per_day INTEGER NOT NULL DEFAULT 0, auto_send INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, launched_at INTEGER);
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  company TEXT NOT NULL, domain TEXT NOT NULL, website TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
  email TEXT, email_source TEXT NOT NULL DEFAULT '', email_check TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '', linkedin TEXT NOT NULL DEFAULT '',
  hook TEXT NOT NULL DEFAULT '', fit TEXT NOT NULL DEFAULT '', sources TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'new', inbox TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS leads_email ON leads(email) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_campaign ON leads(campaign_id, status);
CREATE INDEX IF NOT EXISTS leads_domain ON leads(domain);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  step INTEGER NOT NULL, subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', send_after INTEGER, sent_at INTEGER, inbox TEXT, message_id TEXT,
  error TEXT, created_at INTEGER NOT NULL,
  UNIQUE (lead_id, step));
CREATE INDEX IF NOT EXISTS messages_due ON messages(status, send_after);
CREATE INDEX IF NOT EXISTS messages_mid ON messages(message_id);
CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY, lead_id TEXT REFERENCES leads(id) ON DELETE CASCADE, inbox TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE, in_reply_to TEXT, from_email TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '', received_at INTEGER NOT NULL, intent TEXT, summary TEXT, draft TEXT,
  status TEXT NOT NULL DEFAULT 'new', handled_at INTEGER, sent_message_id TEXT);
CREATE INDEX IF NOT EXISTS replies_status ON replies(status, received_at);
CREATE TABLE IF NOT EXISTS inboxes (
  email TEXT PRIMARY KEY, first_send_at INTEGER, last_sent_at INTEGER, next_send_at INTEGER,
  last_uid INTEGER, uid_validity TEXT);
CREATE TABLE IF NOT EXISTS suppressions (value TEXT PRIMARY KEY, reason TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
  campaign_id TEXT, lead_id TEXT, data TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS spend (day TEXT PRIMARY KEY, usd REAL NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, searches INTEGER NOT NULL DEFAULT 0);
`;

export const id = (prefix) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
export const normEmail = (e) => (e ? String(e).trim().toLowerCase() : null);
export const domainOf = (e) => (e && e.includes('@') ? e.split('@')[1].toLowerCase() : '');

const CAMPAIGN_FIELDS = ['name', 'segment', 'titles', 'geography', 'company_size', 'angle', 'daily_limit', 'followup_days', 'status', 'auto_leads_per_day', 'auto_send'];
const LEAD_FIELDS = ['company', 'domain', 'website', 'first_name', 'last_name', 'title', 'email', 'email_source', 'email_check', 'country', 'linkedin', 'hook', 'fit', 'status', 'inbox'];

export class Store {
  /** @param {string} file path to the database, or ':memory:' */
  constructor(file, { now = () => Date.now() } = {}) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    this.migrate();
    this.now = now;
  }

  // Columns added after 0.1.0. CREATE TABLE IF NOT EXISTS leaves older databases as they were.
  migrate() {
    const add = (table, col, def) => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      if (!cols.includes(col)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    };
    add('campaigns', 'auto_leads_per_day', 'INTEGER NOT NULL DEFAULT 0');
    add('campaigns', 'auto_send', 'INTEGER NOT NULL DEFAULT 0');
    add('leads', 'email_check', "TEXT NOT NULL DEFAULT ''");
    add('leads', 'country', "TEXT NOT NULL DEFAULT ''");
  }

  static open(dataDir, opts) { return new Store(path.join(dataDir, 'autogtm.db'), opts); }

  close() { this.db.close(); }

  tx(fn) {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // ---- settings: the company profile and sender details, stored as JSON values
  get(key, dflt = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : dflt;
  }
  set(key, value) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
    return value;
  }
  profile() { return this.get('profile', {}); }
  setProfile(patch) { return this.set('profile', { ...this.profile(), ...patch }); }
  sender() { return this.get('sender', {}); }
  setSender(patch) { return this.set('sender', { ...this.sender(), ...patch }); }

  // ---- events: an append-only audit log of everything the agent did
  log(kind, data = {}, { campaignId = null, leadId = null } = {}) {
    this.db.prepare('INSERT INTO events (at, kind, campaign_id, lead_id, data) VALUES (?, ?, ?, ?, ?)').run(this.now(), kind, campaignId, leadId, JSON.stringify(data));
  }
  events({ limit = 100, campaignId } = {}) {
    const rows = campaignId
      ? this.db.prepare('SELECT * FROM events WHERE campaign_id = ? ORDER BY id DESC LIMIT ?').all(campaignId, limit)
      : this.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(limit);
    return rows.map((r) => ({ ...r, data: JSON.parse(r.data) }));
  }

  // ---- spend
  day(t = this.now()) { return new Date(t).toISOString().slice(0, 10); }
  addSpend(usd, { searches = 0 } = {}) {
    this.db.prepare(`INSERT INTO spend (day, usd, calls, searches) VALUES (?, ?, 1, ?)
      ON CONFLICT(day) DO UPDATE SET usd = usd + excluded.usd, calls = calls + 1, searches = searches + excluded.searches`).run(this.day(), usd, searches);
  }
  spendToday() { return this.db.prepare('SELECT * FROM spend WHERE day = ?').get(this.day()) || { day: this.day(), usd: 0, calls: 0, searches: 0 }; }
  spendTotal() { return this.db.prepare('SELECT COALESCE(SUM(usd),0) AS usd, COALESCE(SUM(calls),0) AS calls, COALESCE(SUM(searches),0) AS searches FROM spend').get(); }

  // ---- campaigns
  createCampaign(c) {
    const t = this.now();
    const row = { id: id('cmp'), name: c.name || 'Untitled campaign', segment: c.segment || '', titles: c.titles || '', geography: c.geography || '',
      company_size: c.company_size || '', angle: c.angle || '', status: 'draft', daily_limit: Number(c.daily_limit || 20),
      followup_days: JSON.stringify(c.followup_days || [3, 5]), auto_leads_per_day: Number(c.auto_leads_per_day || 0), auto_send: c.auto_send ? 1 : 0 };
    this.db.prepare(`INSERT INTO campaigns (id, name, segment, titles, geography, company_size, angle, status, daily_limit, followup_days, auto_leads_per_day, auto_send, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, row.name, row.segment, row.titles, row.geography, row.company_size, row.angle, row.status, row.daily_limit, row.followup_days, row.auto_leads_per_day, row.auto_send, t, t);
    this.log('campaign.created', { name: row.name }, { campaignId: row.id });
    return this.campaign(row.id);
  }
  campaign(cid) {
    const c = this.db.prepare('SELECT * FROM campaigns WHERE id = ?').get(cid);
    return c ? { ...c, followup_days: JSON.parse(c.followup_days) } : null;
  }
  campaigns() { return this.db.prepare('SELECT * FROM campaigns ORDER BY created_at').all().map((c) => ({ ...c, followup_days: JSON.parse(c.followup_days) })); }
  updateCampaign(cid, patch) {
    const sets = [], vals = [];
    for (const k of CAMPAIGN_FIELDS) if (patch[k] !== undefined) { sets.push(`${k} = ?`); vals.push(k === 'followup_days' ? JSON.stringify(patch[k]) : k === 'auto_send' ? (patch[k] ? 1 : 0) : patch[k]); }
    if (sets.length) this.db.prepare(`UPDATE campaigns SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, this.now(), cid);
    if (patch.launched_at !== undefined) this.db.prepare('UPDATE campaigns SET launched_at = ? WHERE id = ?').run(patch.launched_at, cid);
    return this.campaign(cid);
  }
  deleteCampaign(cid) { this.db.prepare('DELETE FROM campaigns WHERE id = ?').run(cid); }

  campaignStats(cid) {
    const q = (sql) => this.db.prepare(sql).get(cid).n;
    return {
      leads: q('SELECT COUNT(*) AS n FROM leads WHERE campaign_id = ?'),
      ready: q("SELECT COUNT(*) AS n FROM leads WHERE campaign_id = ? AND status = 'ready'"),
      contacted: q("SELECT COUNT(DISTINCT lead_id) AS n FROM messages WHERE campaign_id = ? AND status = 'sent'"),
      sent: q("SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ? AND status = 'sent'"),
      replied: q("SELECT COUNT(*) AS n FROM leads WHERE campaign_id = ? AND status IN ('replied','interested','meeting')"),
      interested: q("SELECT COUNT(*) AS n FROM leads WHERE campaign_id = ? AND status IN ('interested','meeting')"),
      bounced: q("SELECT COUNT(*) AS n FROM leads WHERE campaign_id = ? AND status = 'bounced'"),
      unsubscribed: q("SELECT COUNT(*) AS n FROM leads WHERE campaign_id = ? AND status = 'unsubscribed'"),
    };
  }

  // ---- leads
  /** Leads added to a campaign since a time, with or without an email: what autopilot has already found. */
  leadsAddedSince(campaignId, since) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE campaign_id = ? AND created_at >= ?').get(campaignId, since).n;
  }

  /** Adds a lead unless its email is already known. Returns the lead, or null for a duplicate. */
  addLead(campaignId, l) {
    const t = this.now(), lid = id('lead');
    const email = normEmail(l.email) || null;
    try {
      this.db.prepare(`INSERT INTO leads (id, campaign_id, company, domain, website, first_name, last_name, title, email, email_source, email_check, country, linkedin, hook, fit, sources, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(lid, campaignId, l.company || '', (l.domain || '').toLowerCase(), l.website || '',
        l.first_name || '', l.last_name || '', l.title || '', email, l.email_source || '', l.email_check || '', (l.country || '').toUpperCase(), l.linkedin || '', l.hook || '', l.fit || '',
        JSON.stringify(l.sources || []), l.status || (email ? 'new' : 'no_email'), t, t);
    } catch (e) {
      if (/UNIQUE/.test(String(e.message))) return null;
      throw e;
    }
    return this.lead(lid);
  }
  lead(lid) {
    const l = this.db.prepare('SELECT * FROM leads WHERE id = ?').get(lid);
    return l ? { ...l, sources: JSON.parse(l.sources) } : null;
  }
  leadByEmail(email) {
    const l = this.db.prepare('SELECT * FROM leads WHERE email = ?').get(normEmail(email));
    return l ? { ...l, sources: JSON.parse(l.sources) } : null;
  }
  leads(campaignId, { status } = {}) {
    const rows = status
      ? this.db.prepare('SELECT * FROM leads WHERE campaign_id = ? AND status = ? ORDER BY created_at').all(campaignId, status)
      : this.db.prepare('SELECT * FROM leads WHERE campaign_id = ? ORDER BY created_at').all(campaignId);
    return rows.map((l) => ({ ...l, sources: JSON.parse(l.sources) }));
  }
  knownDomains() { return this.db.prepare('SELECT DISTINCT domain FROM leads').all().map((r) => r.domain); }
  updateLead(lid, patch) {
    const sets = [], vals = [];
    for (const k of LEAD_FIELDS) if (patch[k] !== undefined) { sets.push(`${k} = ?`); vals.push(k === 'email' ? normEmail(patch[k]) : patch[k]); }
    if (sets.length) this.db.prepare(`UPDATE leads SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, this.now(), lid);
    return this.lead(lid);
  }

  // ---- messages
  addMessage(m) {
    const mid = id('msg');
    this.db.prepare(`INSERT INTO messages (id, lead_id, campaign_id, step, subject, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(lead_id, step) DO UPDATE SET subject = excluded.subject, body = excluded.body, status = excluded.status`)
      .run(mid, m.lead_id, m.campaign_id, m.step, m.subject || '', m.body, m.status || 'draft', this.now());
    return this.db.prepare('SELECT * FROM messages WHERE lead_id = ? AND step = ?').get(m.lead_id, m.step);
  }
  message(mid) { return this.db.prepare('SELECT * FROM messages WHERE id = ?').get(mid) || null; }
  messageByMessageId(messageId) { return this.db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId) || null; }
  messages(leadId) { return this.db.prepare('SELECT * FROM messages WHERE lead_id = ? ORDER BY step').all(leadId); }
  updateMessage(mid, patch) {
    const sets = [], vals = [];
    for (const k of ['subject', 'body', 'status', 'send_after', 'sent_at', 'inbox', 'message_id', 'error']) if (patch[k] !== undefined) { sets.push(`${k} = ?`); vals.push(patch[k]); }
    if (sets.length) this.db.prepare(`UPDATE messages SET ${sets.join(', ')} WHERE id = ?`).run(...vals, mid);
    return this.message(mid);
  }
  /** Scheduled messages whose time has come, in active campaigns, oldest first. */
  dueMessages(t = this.now()) {
    return this.db.prepare(`SELECT m.* FROM messages m JOIN campaigns c ON c.id = m.campaign_id
      WHERE m.status = 'scheduled' AND m.send_after <= ? AND c.status = 'active' ORDER BY m.send_after, m.step DESC`).all(t);
  }
  /** Stops a lead's remaining sequence (on a reply, bounce or opt-out). */
  cancelPending(leadId) {
    this.db.prepare("UPDATE messages SET status = 'cancelled' WHERE lead_id = ? AND status IN ('draft','pending','scheduled')").run(leadId);
  }
  sentSince(t, { inbox, campaignId } = {}) {
    if (inbox) return this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent' AND inbox = ? AND sent_at >= ?").get(inbox, t).n;
    if (campaignId) return this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent' AND campaign_id = ? AND sent_at >= ?").get(campaignId, t).n;
    return this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent' AND sent_at >= ?").get(t).n;
  }

  // ---- inbox state (sending pace and IMAP position)
  inboxState(email) {
    return this.db.prepare('SELECT * FROM inboxes WHERE email = ?').get(email) || { email, first_send_at: null, last_sent_at: null, next_send_at: null, last_uid: null, uid_validity: null };
  }
  updateInbox(email, patch) {
    const cur = this.inboxState(email), next = { ...cur, ...patch };
    this.db.prepare(`INSERT INTO inboxes (email, first_send_at, last_sent_at, next_send_at, last_uid, uid_validity) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET first_send_at = excluded.first_send_at, last_sent_at = excluded.last_sent_at,
      next_send_at = excluded.next_send_at, last_uid = excluded.last_uid, uid_validity = excluded.uid_validity`)
      .run(email, next.first_send_at, next.last_sent_at, next.next_send_at, next.last_uid, next.uid_validity);
    return next;
  }
  inboxLoad(email) { return this.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE inbox = ?').get(email).n; }

  // ---- replies
  addReply(r) {
    const rid = id('rep');
    try {
      this.db.prepare(`INSERT INTO replies (id, lead_id, inbox, message_id, in_reply_to, from_email, subject, body, received_at, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(rid, r.lead_id || null, r.inbox, r.message_id, r.in_reply_to || null, normEmail(r.from_email), r.subject || '', r.body || '', r.received_at || this.now(), r.status || 'new');
    } catch (e) {
      if (/UNIQUE/.test(String(e.message))) return null;
      throw e;
    }
    return this.reply(rid);
  }
  reply(rid) { return this.db.prepare('SELECT * FROM replies WHERE id = ?').get(rid) || null; }
  replies({ status, limit = 200 } = {}) {
    return status
      ? this.db.prepare('SELECT * FROM replies WHERE status = ? ORDER BY received_at DESC LIMIT ?').all(status, limit)
      : this.db.prepare('SELECT * FROM replies ORDER BY received_at DESC LIMIT ?').all(limit);
  }
  repliesForLead(leadId) { return this.db.prepare('SELECT * FROM replies WHERE lead_id = ? ORDER BY received_at').all(leadId); }
  updateReply(rid, patch) {
    const sets = [], vals = [];
    for (const k of ['intent', 'summary', 'draft', 'status', 'handled_at', 'sent_message_id']) if (patch[k] !== undefined) { sets.push(`${k} = ?`); vals.push(patch[k]); }
    if (sets.length) this.db.prepare(`UPDATE replies SET ${sets.join(', ')} WHERE id = ?`).run(...vals, rid);
    return this.reply(rid);
  }

  // ---- suppressions: emails or whole domains that must never be contacted
  suppress(value, reason) {
    const v = String(value).trim().toLowerCase().replace(/^@/, '');
    if (!v) return;
    this.db.prepare('INSERT INTO suppressions (value, reason, created_at) VALUES (?, ?, ?) ON CONFLICT(value) DO NOTHING').run(v, reason, this.now());
  }
  unsuppress(value) { this.db.prepare('DELETE FROM suppressions WHERE value = ?').run(String(value).trim().toLowerCase().replace(/^@/, '')); }
  isSuppressed(email) {
    const e = normEmail(email);
    if (!e) return false;
    return !!this.db.prepare('SELECT 1 FROM suppressions WHERE value = ? OR value = ?').get(e, domainOf(e));
  }
  suppressions() { return this.db.prepare('SELECT * FROM suppressions ORDER BY created_at DESC').all(); }

  stats() {
    const one = (sql, ...a) => this.db.prepare(sql).get(...a).n;
    return {
      campaigns: one('SELECT COUNT(*) AS n FROM campaigns'),
      active: one("SELECT COUNT(*) AS n FROM campaigns WHERE status = 'active'"),
      leads: one('SELECT COUNT(*) AS n FROM leads'),
      sent: one("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent'"),
      sent_24h: this.sentSince(this.now() - 86400000),
      replies: one('SELECT COUNT(*) AS n FROM replies WHERE lead_id IS NOT NULL'),
      interested: one("SELECT COUNT(*) AS n FROM leads WHERE status IN ('interested','meeting')"),
      awaiting_you: one("SELECT COUNT(*) AS n FROM replies WHERE status = 'drafted'"),
      bounced: one("SELECT COUNT(*) AS n FROM leads WHERE status = 'bounced'"),
      unsubscribed: one("SELECT COUNT(*) AS n FROM leads WHERE status = 'unsubscribed'"),
    };
  }
}
