// The one place autogtm talks to Claude. Two shapes of call:
//   structured(): one request, JSON out (company profile, emails, reply triage)
//   research():   a web-search loop that ends when Claude submits its findings through a tool
// Every call is priced and counted against a daily budget before it is made.
import Anthropic from '@anthropic-ai/sdk';

// $ per million tokens [input, output]. Web search is $10 per 1,000 searches.
const PRICES = {
  'claude-fable-5-2': [8, 40],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
};
const SEARCH_USD = 0.01;

export class BudgetError extends Error {
  constructor(spent, budget) {
    super(`Today's AI budget is used up ($${spent.toFixed(2)} of $${budget.toFixed(2)}). It resets at midnight UTC, or raise AUTOGTM_DAILY_BUDGET_USD.`);
    this.name = 'BudgetError';
  }
}

export function priceOf(model, usage = {}) {
  const [pin, pout] = PRICES[model] || PRICES['claude-opus-5-5'];
  const searches = usage.server_tool_use?.web_search_requests || 0;
  const usd = ((usage.input_tokens || 0) * pin
    + (usage.output_tokens || 0) * pout
    + (usage.cache_creation_input_tokens || 0) * pin * 1.25
    + (usage.cache_read_input_tokens || 0) * pin * 0.1) / 1e6 + searches * SEARCH_USD;
  return { usd, searches };
}

const textOf = (msg) => msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');

/**
 * @param {{ model: string, store: import('./store.js').Store, dailyBudgetUsd: number, client?: any }} opts
 */
export function createLLM({ model, store, dailyBudgetUsd, client }) {
  let anthropic = client;
  const api = () => (anthropic ??= new Anthropic());

  async function call(params) {
    const spent = store.spendToday().usd;
    if (spent >= dailyBudgetUsd) throw new BudgetError(spent, dailyBudgetUsd);
    const res = await api().beta.messages.create({
      model,
      // If a safety classifier declines, the API re-runs the request on a suitable model instead of failing.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      ...params,
    });
    const { usd, searches } = priceOf(res.model || model, res.usage);
    store.addSpend(usd, { searches });
    if (res.stop_reason === 'refusal') throw new Error(`Claude declined this request${res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : ''}`);
    return res;
  }

  /** One request that must answer with JSON matching `schema`. */
  async function structured({ system, prompt, schema, effort = 'low', maxTokens = 16000 }) {
    const res = await call({
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: prompt }],
      output_config: { effort, format: { type: 'json_schema', schema } },
    });
    if (res.stop_reason === 'max_tokens') throw new Error('Claude ran out of room before finishing its answer');
    return JSON.parse(textOf(res));
  }

  /**
   * Lets Claude search the web, then collects its findings from a strict `submit` tool call.
   * @param {{ system: string, prompt: string, submit: { name: string, description: string, schema: object }, maxSearches?: number, effort?: string }} o
   */
  async function research({ system, prompt, submit, maxSearches = 12, effort = 'medium' }) {
    const tools = [
      { type: 'web_search_20260318', name: 'web_search', max_uses: maxSearches },
      { name: submit.name, description: submit.description, strict: true, input_schema: submit.schema },
    ];
    const messages = [{ role: 'user', content: prompt }];
    let container, nudges = 0;
    for (let turn = 0; turn < 12; turn++) {
      const res = await call({ max_tokens: 32000, system, tools, messages, output_config: { effort }, ...(container ? { container } : {}) });
      if (res.container?.id) container = res.container.id;
      messages.push({ role: 'assistant', content: res.content });
      const submitted = res.content.find((b) => b.type === 'tool_use' && b.name === submit.name);
      if (submitted) return submitted.input;
      if (res.stop_reason === 'pause_turn') continue; // a long server-side search turn: send it back to resume
      if (res.stop_reason === 'tool_use') {
        // Only our submit tool runs client-side; answer anything else so the loop can continue.
        const others = res.content.filter((b) => b.type === 'tool_use');
        messages.push({ role: 'user', content: others.map((b) => ({ type: 'tool_result', tool_use_id: b.id, is_error: true, content: `Unknown tool ${b.name}. Use ${submit.name}.` })) });
        continue;
      }
      if (++nudges > 2) break;
      messages.push({ role: 'user', content: `Now call ${submit.name} with what you found. Submit an empty list rather than guessing.` });
    }
    throw new Error(`Research ended without results (${submit.name} was never called)`);
  }

  return { structured, research, model, backend: 'api' };
}
