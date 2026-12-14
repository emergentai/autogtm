// A second way to reach Claude: run Claude Code headless (`claude -p`), signed in with a
// Claude subscription (CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`) instead of an API key.
// Same interface as llm.js: structured() and research().
import { spawn } from 'node:child_process';
import { BudgetError } from './llm.js';

/** Runs `claude -p` with the prompt on stdin and returns its parsed JSON result. */
export function runClaude(bin, args, input, { timeoutMs = 600000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`Claude Code took longer than ${Math.round(timeoutMs / 60000)} minutes`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e.code === 'ENOENT' ? new Error(`Claude Code (${bin}) is not installed. Install it with: npm install -g @anthropic-ai/claude-code`) : e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      let res;
      try { res = JSON.parse(out); } catch {
        return reject(new Error(`Claude Code failed (exit ${code}): ${(err || out).trim().slice(0, 500) || 'no output'}`));
      }
      resolve(res);
    });
    child.stdin.end(input);
  });
}

// Keep each run self-contained: no user settings, hooks, MCP servers, skills or saved sessions.
const BASE = ['-p', '--output-format', 'json', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands'];

/**
 * @param {{ model: string, store: import('./store.js').Store, dailyBudgetUsd: number, bin?: string, timeoutMs?: number }} opts
 */
export function createClaudeCodeLLM({ model, store, dailyBudgetUsd, bin = 'claude', timeoutMs }) {
  async function run({ system, prompt, schema, tools, effort, maxTurns }) {
    const spent = store.spendToday().usd;
    if (spent >= dailyBudgetUsd) throw new BudgetError(spent, dailyBudgetUsd);
    const args = [...BASE, '--model', model, '--system-prompt', system, '--json-schema', JSON.stringify(schema), '--max-turns', String(maxTurns)];
    if (effort) args.push('--effort', effort);
    if (tools.length) args.push('--tools', tools.join(','), '--allowedTools', tools.join(','));
    else args.push('--tools', '');
    const res = await runClaude(bin, args, prompt, { timeoutMs });
    // With a subscription nothing is billed per call; this is what the same work would cost on the API,
    // recorded so the daily budget still limits how much of the subscription autogtm uses.
    store.addSpend(Number(res.total_cost_usd) || 0, { searches: res.usage?.server_tool_use?.web_search_requests || 0 });
    if (res.is_error || res.subtype !== 'success') throw new Error(`Claude Code: ${res.result || res.subtype || 'error'}${res.api_error_status ? ` (HTTP ${res.api_error_status})` : ''}`);
    if (res.structured_output) return res.structured_output;
    try { return JSON.parse(res.result); } catch { throw new Error('Claude Code did not return the expected JSON'); }
  }

  return {
    model,
    backend: 'claude-code',
    structured: ({ system, prompt, schema, effort = 'low' }) => run({ system, prompt, schema, tools: [], effort, maxTurns: 3 }),
    research: ({ system, prompt, submit, maxSearches = 12, effort = 'medium' }) => run({
      system: `${system}\nUse web search to research. Make at most ${maxSearches} searches. Finish by returning your findings in the required JSON format (${submit.description}).`,
      prompt, schema: submit.schema, tools: ['WebSearch', 'WebFetch'], effort, maxTurns: maxSearches * 2 + 6,
    }),
  };
}
