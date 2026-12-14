import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { createLLM, priceOf, BudgetError } from '../src/llm.js';

/** A fake Anthropic client that replays canned responses and records requests. */
function fakeClient(responses) {
  const requests = [];
  return {
    requests,
    beta: { messages: { create: async (params) => { requests.push(structuredClone(params)); const r = responses.shift(); if (!r) throw new Error('no more responses'); return r; } } },
  };
}
const usage = (i = 1000, o = 500, extra = {}) => ({ input_tokens: i, output_tokens: o, ...extra });

test('priceOf counts tokens, cache and web searches', () => {
  const p = priceOf('claude-opus-5-5', usage(1_000_000, 100_000, { server_tool_use: { web_search_requests: 3 }, cache_read_input_tokens: 1_000_000 }));
  assert.equal(p.searches, 3);
  assert.equal(Number(p.usd.toFixed(4)), Number((4 + 2 + 0.4 + 0.03).toFixed(4)));
  assert.ok(priceOf('unknown-model', usage()).usd > 0, 'unknown models are priced, not free');
});

test('structured sends a JSON schema and parses the answer', async () => {
  const store = new Store(':memory:');
  const client = fakeClient([{ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: usage(), content: [{ type: 'text', text: '{"a":1}' }] }]);
  const llm = createLLM({ model: 'claude-opus-5-5', store, dailyBudgetUsd: 5, client });
  const out = await llm.structured({ system: 's', prompt: 'p', schema: { type: 'object' } });
  assert.deepEqual(out, { a: 1 });
  const req = client.requests[0];
  assert.equal(req.model, 'claude-opus-5-5');
  assert.deepEqual(req.output_config.format, { type: 'json_schema', schema: { type: 'object' } });
  assert.equal(req.fallbacks, 'default');
  assert.ok(req.betas.includes('server-side-fallback-2026-07-01'));
  assert.equal(store.spendToday().calls, 1);
  assert.ok(store.spendToday().usd > 0);
});

test('research resumes paused turns, keeps the container, and returns the submitted input', async () => {
  const store = new Store(':memory:');
  const client = fakeClient([
    { model: 'claude-opus-5-5', stop_reason: 'pause_turn', container: { id: 'cnt_1' }, usage: usage(10, 10, { server_tool_use: { web_search_requests: 2 } }), content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }] },
    { model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: usage(10, 10), content: [{ type: 'text', text: 'I found some.' }] },
    { model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: usage(10, 10), content: [{ type: 'tool_use', id: 't1', name: 'submit_leads', input: { leads: [{ company: 'X' }] } }] },
  ]);
  const llm = createLLM({ model: 'claude-opus-5-5', store, dailyBudgetUsd: 5, client });
  const out = await llm.research({ system: 's', prompt: 'p', submit: { name: 'submit_leads', description: 'd', schema: { type: 'object' } } });
  assert.deepEqual(out, { leads: [{ company: 'X' }] });
  assert.equal(client.requests.length, 3);
  assert.equal(client.requests[1].container, 'cnt_1');
  assert.equal(client.requests[0].tools[0].type, 'web_search_20260318');
  assert.equal(client.requests[0].tools[1].strict, true);
  // After a plain end_turn, the model is nudged to submit.
  assert.match(client.requests[2].messages.at(-1).content, /call submit_leads/);
  assert.equal(store.spendToday().searches, 2);
});

test('research gives up when nothing is ever submitted', async () => {
  const store = new Store(':memory:');
  const end = () => ({ model: 'm', stop_reason: 'end_turn', usage: usage(1, 1), content: [{ type: 'text', text: 'hmm' }] });
  const client = fakeClient([end(), end(), end(), end()]);
  const llm = createLLM({ model: 'claude-opus-5-5', store, dailyBudgetUsd: 5, client });
  await assert.rejects(llm.research({ system: 's', prompt: 'p', submit: { name: 'submit_x', description: 'd', schema: {} } }), /never called/);
});

test('calls stop once the daily budget is spent', async () => {
  const store = new Store(':memory:');
  store.addSpend(5.01);
  const llm = createLLM({ model: 'claude-opus-5-5', store, dailyBudgetUsd: 5, client: fakeClient([]) });
  await assert.rejects(llm.structured({ system: 's', prompt: 'p', schema: {} }), BudgetError);
});

test('a refusal is an error, not an empty answer', async () => {
  const store = new Store(':memory:');
  const client = fakeClient([{ model: 'm', stop_reason: 'refusal', stop_details: { explanation: 'nope' }, usage: usage(), content: [] }]);
  const llm = createLLM({ model: 'claude-opus-5-5', store, dailyBudgetUsd: 5, client });
  await assert.rejects(llm.structured({ system: 's', prompt: 'p', schema: {} }), /declined.*nope/);
});
