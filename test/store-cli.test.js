import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store } from '../src/store.js';
import { serve } from '../src/server.js';
import { loadConfig } from '../src/config.js';

test('a lead email is unique across campaigns', () => {
  const s = new Store(':memory:');
  const a = s.createCampaign({ name: 'a' }), b = s.createCampaign({ name: 'b' });
  assert.ok(s.addLead(a.id, { company: 'X', domain: 'x.io', email: 'Sam@X.io' }));
  assert.equal(s.addLead(b.id, { company: 'X', domain: 'x.io', email: 'sam@x.io' }), null);
  assert.ok(s.addLead(b.id, { company: 'Y', domain: 'y.io' }), 'leads without email are fine');
  assert.ok(s.addLead(b.id, { company: 'Z', domain: 'z.io' }));
});

test('suppression covers an address or its whole domain', () => {
  const s = new Store(':memory:');
  s.suppress('@Competitor.com', 'blacklist');
  s.suppress('one@else.io', 'unsubscribed');
  assert.ok(s.isSuppressed('ceo@competitor.com'));
  assert.ok(s.isSuppressed('ONE@else.io'));
  assert.ok(!s.isSuppressed('two@else.io'));
  s.unsuppress('competitor.com');
  assert.ok(!s.isSuppressed('ceo@competitor.com'));
});

test('the database lives in one file and survives a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autogtm-'));
  const s1 = Store.open(dir);
  s1.setSender({ name: 'K' });
  s1.createCampaign({ name: 'kept' });
  s1.close();
  const s2 = Store.open(dir);
  assert.equal(s2.sender().name, 'K');
  assert.equal(s2.campaigns()[0].name, 'kept');
  s2.close();
});

test('config reads the environment', () => {
  const c = loadConfig({ AUTOGTM_API_KEY: 'k', AUTOGTM_BASE_URL: 'https://x.io/', AUTOGTM_AUTO_REPLY: 'on', AUTOGTM_DRY_RUN: 'true', AUTOGTM_GUESS_EMAILS: 'off' });
  assert.equal(c.baseUrl, 'https://x.io');
  assert.equal(c.autoReply, true);
  assert.equal(c.dryRun, true);
  assert.equal(c.guessEmails, false);
  assert.equal(c.model, 'claude-opus-5-5');
  assert.ok(c.secret.length > 20, 'a secret is derived from the API key');
  assert.equal(loadConfig({}).autoReply, false, 'auto-reply is off by default');
});

test('the server will not listen publicly without an API key', () => {
  assert.throws(() => serve({ ...loadConfig({}), host: '0.0.0.0' }), /AUTOGTM_API_KEY/);
});

const bin = path.join(import.meta.dirname, '..', 'bin', 'autogtm.js');
const run = (args, env = {}) => execFileSync(process.execPath, ['--no-warnings', bin, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });

test('cli: help, init and local commands', () => {
  assert.match(run(['help']), /autogtm .*open-source AI outbound/);
  const init = run(['init']);
  assert.match(init, /AUTOGTM_API_KEY=[\w-]{20,}/);
  assert.match(init, /AUTOGTM_DRY_RUN=on/);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'autogtm-cli-'));
  const env = { AUTOGTM_DATA: data };
  assert.match(run(['campaigns'], env), /No campaigns yet/);
  run(['sender', '--name', 'Robin', '--postal-address', '1 King St'], env);
  run(['blacklist', 'rival.com'], env);
  const status = JSON.parse(run(['status'], env));
  assert.equal(status.sender.name, 'Robin');
  assert.equal(status.sender.postal_address, '1 King St');
  assert.throws(() => run(['nope'], env), /Unknown command/);
});

test('the dashboard scripts parse', () => {
  for (const f of ['app.js', 'login.js']) execFileSync(process.execPath, ['--check', path.join(import.meta.dirname, '..', 'site', 'assets', f)]);
});
