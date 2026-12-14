import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { createClaudeCodeLLM } from '../src/llm-claude-code.js';
import { BudgetError } from '../src/llm.js';
import { loadConfig } from '../src/config.js';
import { LEADS_SUBMIT } from '../src/prompts.js';

const bin = path.join(import.meta.dirname, 'fake-claude.mjs');
function setup(mode = 'ok') {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'autogtm-cc-')), 'calls.jsonl');
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_MODE = mode;
  const store = new Store(':memory:');
  const llm = createClaudeCodeLLM({ model: 'claude-opus-5-5', store, dailyBudgetUsd: 5, bin });
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { store, llm, calls };
}
const flag = (args, name) => args[args.indexOf(name) + 1];

test('structured runs claude -p with no tools, the schema and the prompt on stdin', async () => {
  const { llm, store, calls } = setup();
  const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false };
  assert.deepEqual(await llm.structured({ system: 'be brief', prompt: 'hello there', schema }), { answer: 'ok' });
  const [{ args, input }] = calls();
  assert.equal(input, 'hello there');
  assert.equal(args[0], '-p');
  assert.equal(flag(args, '--output-format'), 'json');
  assert.equal(flag(args, '--tools'), '');
  assert.equal(flag(args, '--model'), 'claude-opus-5-5');
  assert.equal(flag(args, '--system-prompt'), 'be brief');
  assert.equal(flag(args, '--effort'), 'low');
  assert.deepEqual(JSON.parse(flag(args, '--json-schema')), schema);
  assert.ok(args.includes('--no-session-persistence') && args.includes('--strict-mcp-config'));
  assert.equal(flag(args, '--setting-sources'), '', 'no user settings, hooks or CLAUDE.md');
  assert.equal(store.spendToday().usd, 0.12, 'the notional cost is recorded against the daily budget');
  assert.equal(llm.backend, 'claude-code');
});

test('research allows only web search and fetch, and returns the structured findings', async () => {
  const { llm, store, calls } = setup();
  const out = await llm.research({ system: 'find', prompt: 'p', submit: LEADS_SUBMIT, maxSearches: 5 });
  assert.equal(out.leads[0].company, 'Beta Corp');
  const { args } = calls()[0];
  assert.equal(flag(args, '--tools'), 'WebSearch,WebFetch');
  assert.equal(flag(args, '--allowedTools'), 'WebSearch,WebFetch');
  assert.equal(flag(args, '--max-turns'), '16');
  assert.match(flag(args, '--system-prompt'), /at most 5 searches/);
  assert.equal(store.spendToday().searches, 4);
});

test('falls back to parsing the result text when there is no structured_output', async () => {
  const { llm } = setup('text');
  assert.deepEqual(await llm.structured({ system: 's', prompt: 'p', schema: { type: 'object', properties: { answer: { type: 'string' } } } }), { answer: 'ok' });
});

test('errors from Claude Code are reported, not swallowed', async () => {
  await assert.rejects(setup('error').llm.structured({ system: 's', prompt: 'p', schema: { type: 'object', properties: {} } }), /max turns/);
  await assert.rejects(setup('crash').llm.structured({ system: 's', prompt: 'p', schema: { type: 'object', properties: {} } }), /Invalid API key/);
  const missing = createClaudeCodeLLM({ model: 'm', store: new Store(':memory:'), dailyBudgetUsd: 5, bin: '/nope/claude' });
  await assert.rejects(missing.structured({ system: 's', prompt: 'p', schema: {} }), /not installed/);
});

test('the daily budget applies to subscription runs too', async () => {
  const { llm, store } = setup();
  store.addSpend(5);
  await assert.rejects(llm.structured({ system: 's', prompt: 'p', schema: {} }), BudgetError);
});

test('config picks the backend from what credentials are set', () => {
  assert.equal(loadConfig({ ANTHROPIC_API_KEY: 'k' }).llm, 'api');
  assert.equal(loadConfig({ CLAUDE_CODE_OAUTH_TOKEN: 't' }).llm, 'claude-code');
  assert.equal(loadConfig({ ANTHROPIC_API_KEY: 'k', AUTOGTM_LLM: 'claude-code' }).llm, 'claude-code');
  assert.equal(loadConfig({ AUTOGTM_CLAUDE_BIN: '/x/claude' }).claudeBin, '/x/claude');
});
