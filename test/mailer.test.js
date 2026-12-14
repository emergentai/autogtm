import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { unsubscribeToken, readUnsubscribeToken, composeText, latestText, toIncoming, newMessageId } from '../src/mailer.js';
import { parseInboxes } from '../src/config.js';
import { htmlToText, guessEmail, acceptsMail, normalizeUrl } from '../src/web.js';

test('unsubscribe tokens round-trip and resist tampering', () => {
  const t = unsubscribeToken('lead_abc', 's3cret');
  assert.equal(readUnsubscribeToken(t, 's3cret'), 'lead_abc');
  assert.equal(readUnsubscribeToken(t, 'other'), null);
  const forged = Buffer.from('lead_xyz').toString('base64url') + '.' + t.split('.')[1];
  assert.equal(readUnsubscribeToken(forged, 's3cret'), null);
  assert.equal(readUnsubscribeToken('garbage', 's3cret'), null);
});

test('composeText adds signature, postal address and unsubscribe link', () => {
  const text = composeText({ body: 'Hi Sam,\n\nWorth a look?  ', sender: { name: 'Robin', title: 'Founder', company: 'Acme', postal_address: '1 King St' }, unsubscribeUrl: 'https://x/u/t' });
  assert.equal(text, 'Hi Sam,\n\nWorth a look?\n\nRobin\nFounder, Acme\n\n--\n1 King St\nNot relevant? Reply "no thanks" or unsubscribe: https://x/u/t\n');
});

test('latestText drops quoted history', () => {
  assert.equal(latestText('Sounds good!\n\nOn Tue, Dec 15, 2026 Robin wrote:\n> Hi Sam'), 'Sounds good!');
  assert.equal(latestText('Yes\n-----Original Message-----\nFrom: x'), 'Yes');
});

test('newMessageId uses the sending domain', () => {
  assert.match(newMessageId('a@out.acme.com'), /^<[\w.]+@out\.acme\.com>$/);
});

test('a real nodemailer message carries threading and one-click unsubscribe headers', async () => {
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const info = await t.sendMail({ from: 'a@x.com', to: 'b@y.com', subject: 'Re: hi', text: 'hello', messageId: '<m2@x.com>', inReplyTo: '<m1@x.com>', references: ['<m1@x.com>'],
    headers: { 'List-Unsubscribe': '<https://x/u/t>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
  const parsed = await simpleParser(info.message);
  assert.equal(parsed.messageId, '<m2@x.com>');
  assert.equal(parsed.inReplyTo, '<m1@x.com>');
  assert.match(info.message.toString(), /\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n/);
  assert.deepEqual(parsed.headers.get('list').unsubscribe, { url: 'https://x/u/t' });
});

test('toIncoming reads replies and recognises bounces', async () => {
  const reply = await simpleParser([
    'From: Sam Lee <Sam@Beta.io>', 'To: robin@out.acme.com', 'Subject: Re: quick idea', 'Message-ID: <r1@beta.io>', 'In-Reply-To: <m1@out.acme.com>',
    'References: <m0@out.acme.com> <m1@out.acme.com>', 'Date: Tue, 15 Dec 2026 15:00:00 +0000', '', 'Tell me more.', '', 'On Mon, Robin wrote:', '> hi', '',
  ].join('\r\n'));
  const r = toIncoming(reply, 7);
  assert.equal(r.from_email, 'sam@beta.io');
  assert.equal(r.in_reply_to, '<m1@out.acme.com>');
  assert.deepEqual(r.references, ['<m0@out.acme.com>', '<m1@out.acme.com>']);
  assert.equal(r.body, 'Tell me more.');
  assert.equal(r.bounce, null);

  const dsn = await simpleParser([
    'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>', 'To: robin@out.acme.com', 'Subject: Delivery Status Notification (Failure)', 'Message-ID: <b1@google>',
    'X-Failed-Recipients: nobody@beta.io', '', "Address not found. Your message wasn't delivered to nobody@beta.io", '',
  ].join('\r\n'));
  assert.deepEqual(toIncoming(dsn, 8).bounce, { recipient: 'nobody@beta.io' });
});

test('inboxes parse with Google Workspace defaults', () => {
  const [i] = parseInboxes('[{"email":"Robin@Out.com","password":"p"}]');
  assert.equal(i.email, 'robin@out.com');
  assert.equal(i.smtpHost, 'smtp.gmail.com');
  assert.equal(i.imapPort, 993);
  assert.equal(i.dailyCap, 25);
  assert.equal(i.rampDays, 3);
  assert.throws(() => parseInboxes('nope'), /JSON/);
  assert.throws(() => parseInboxes('[{"email":"a@b.c"}]'), /password/);
  assert.deepEqual(parseInboxes(''), []);
});

test('web helpers', async () => {
  assert.match(htmlToText('<title>T</title><style>.a{}</style><p>Hello&nbsp;there</p><script>bad()</script>'), /Title: T\nHello there/);
  assert.equal(guessEmail('José', "O'Neil", 'x.io'), 'jose.oneil@x.io');
  assert.equal(guessEmail('Cher', '', 'x.io'), 'cher@x.io');
  assert.equal(guessEmail('', 'x', 'x.io'), null);
  assert.equal(normalizeUrl('acme.com').href, 'https://acme.com/');
  assert.throws(() => normalizeUrl('ftp://x'), /http/);
  assert.equal(await acceptsMail('x.io', { resolver: { resolveMx: async () => [{ exchange: '.', priority: 0 }], resolve4: async () => ['1.1.1.1'] } }), false, 'null MX means no mail');
  assert.equal(await acceptsMail('x.io', { resolver: { resolveMx: async () => { throw new Error('x'); }, resolve4: async () => ['1.1.1.1'] } }), true, 'A record fallback');
});
