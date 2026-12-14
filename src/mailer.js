// Sending through your own inboxes (SMTP) and reading replies back (IMAP).
// Defaults suit Google Workspace with an app password; any SMTP/IMAP provider works.
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

// ---------------------------------------------------------------- unsubscribe links
export function unsubscribeToken(leadId, secret) {
  const sig = createHmac('sha256', secret).update('unsub:' + leadId).digest('base64url').slice(0, 22);
  return `${Buffer.from(leadId).toString('base64url')}.${sig}`;
}
export function readUnsubscribeToken(token, secret) {
  const [a, sig] = String(token || '').split('.');
  if (!a || !sig) return null;
  let leadId;
  try { leadId = Buffer.from(a, 'base64url').toString(); } catch { return null; }
  const want = unsubscribeToken(leadId, secret).split('.')[1];
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  return leadId;
}

/** Builds the full text of an outgoing email: body, signature, and the legally required footer. */
export function composeText({ body, sender, unsubscribeUrl }) {
  const sig = [sender.name, [sender.title, sender.company].filter(Boolean).join(', ')].filter(Boolean).join('\n');
  // CASL wants the business named with a mailing address and a way to reach it (a website counts).
  const footer = [[sender.website && sender.company, sender.website].filter(Boolean).join(' · '), sender.postal_address, `Not relevant? Reply "no thanks" or unsubscribe: ${unsubscribeUrl}`].filter(Boolean).join('\n');
  return `${body.trim()}\n\n${sig}\n\n--\n${footer}\n`;
}

export function newMessageId(fromEmail) {
  const domain = String(fromEmail).split('@')[1] || 'autogtm.local';
  return `<${Date.now().toString(36)}.${randomBytes(8).toString('hex')}@${domain}>`;
}

/** Strips quoted history and signatures from a reply so only the new text is classified. */
export function latestText(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const line of lines) {
    if (/^On .+wrote:\s*$/.test(line) || /^-{2,}\s*Original Message/i.test(line) || /^From: /.test(line) || /^>/.test(line)) break;
    out.push(line);
  }
  return out.join('\n').trim() || String(text || '').trim();
}

const BOUNCE_FROM = /^(mailer-daemon|postmaster)@/i;

/** Recognises delivery-failure reports and returns the address that failed, if found. */
export function bounceInfo(parsed) {
  const from = parsed.from?.value?.[0]?.address || '';
  const ctype = String(parsed.headers?.get?.('content-type')?.value || '');
  const isReport = BOUNCE_FROM.test(from) || /multipart\/report/i.test(ctype) || /delivery status notification|undeliverable|delivery has failed|returned mail/i.test(parsed.subject || '');
  if (!isReport) return null;
  const failed = parsed.headers?.get?.('x-failed-recipients');
  const text = `${parsed.text || ''}\n${(parsed.attachments || []).map((a) => (a.contentType?.includes('delivery-status') ? a.content.toString() : '')).join('\n')}`;
  const m = (failed && String(failed).match(/[^\s,<>]+@[^\s,<>]+/)) || text.match(/Final-Recipient:\s*rfc822;\s*<?([^\s>]+@[^\s>]+)/i) || text.match(/(?:to|address)\s*<?([^\s<>@]+@[^\s<>]+\.[a-z]{2,})>?\s*(?:could not|couldn't|was not|wasn't|failed)/i);
  return { recipient: m ? String(m[1] || m[0]).toLowerCase().replace(/[.>]+$/, '') : null };
}

/** Normalises a parsed email into what autogtm stores. */
export function toIncoming(parsed, uid) {
  const refs = parsed.references ? [].concat(parsed.references) : [];
  return {
    uid,
    message_id: parsed.messageId || `<uid-${uid}@unknown>`,
    in_reply_to: parsed.inReplyTo || null,
    references: refs,
    from_email: (parsed.from?.value?.[0]?.address || '').toLowerCase(),
    subject: parsed.subject || '',
    body: latestText(parsed.text || ''),
    received_at: (parsed.date || new Date()).getTime(),
    bounce: bounceInfo(parsed),
  };
}

/**
 * The real mailer. Interface (also implemented by the test fake):
 *   send(inbox, { to, subject, text, messageId, inReplyTo, references, headers }) -> { messageId }
 *   fetchNew(inbox, { lastUid, uidValidity }) -> { messages, lastUid, uidValidity }
 */
export function createMailer() {
  const transports = new Map();
  const transport = (inbox) => {
    if (!transports.has(inbox.email)) {
      transports.set(inbox.email, nodemailer.createTransport({
        host: inbox.smtpHost, port: inbox.smtpPort, secure: inbox.smtpPort === 465,
        auth: { user: inbox.user, pass: inbox.password }, pool: true, maxConnections: 1,
      }));
    }
    return transports.get(inbox.email);
  };

  return {
    async send(inbox, m) {
      const info = await transport(inbox).sendMail({
        from: inbox.name ? { name: inbox.name, address: inbox.email } : inbox.email,
        to: m.to, subject: m.subject, text: m.text, messageId: m.messageId,
        inReplyTo: m.inReplyTo, references: m.references, headers: m.headers,
      });
      return { messageId: info.messageId || m.messageId };
    },

    async fetchNew(inbox, { lastUid, uidValidity }) {
      const client = new ImapFlow({ host: inbox.imapHost, port: inbox.imapPort, secure: true, auth: { user: inbox.user, pass: inbox.password }, logger: false });
      await client.connect();
      const messages = [];
      try {
        const lock = await client.getMailboxLock('INBOX');
        try {
          const box = client.mailbox;
          const validity = String(box.uidValidity);
          // First run (or the mailbox was rebuilt): start from now, don't import history.
          if (!lastUid || validity !== uidValidity) return { messages: [], lastUid: Math.max(0, Number(box.uidNext) - 1), uidValidity: validity };
          let maxUid = lastUid;
          if (Number(box.uidNext) - 1 > lastUid) {
            for await (const msg of client.fetch(`${lastUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
              if (msg.uid <= lastUid) continue;
              maxUid = Math.max(maxUid, msg.uid);
              messages.push(toIncoming(await simpleParser(msg.source), msg.uid));
            }
          }
          return { messages, lastUid: maxUid, uidValidity: validity };
        } finally { lock.release(); }
      } finally { await client.logout().catch(() => {}); }
    },

    close() { for (const t of transports.values()) t.close(); },
  };
}

/** Logs instead of sending. Used with AUTOGTM_DRY_RUN=on. */
export function createDryRunMailer(log = console.log) {
  return {
    async send(inbox, m) { log(`[dry run] ${inbox.email} -> ${m.to}: ${m.subject}`); return { messageId: m.messageId }; },
    async fetchNew(_inbox, state) { return { messages: [], lastUid: state.lastUid || 1, uidValidity: state.uidValidity || 'dry' }; },
    close() {},
  };
}
