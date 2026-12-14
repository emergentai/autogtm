#!/usr/bin/env node
// Stands in for `claude -p` in tests. Records its arguments and stdin to FAKE_CLAUDE_LOG and
// answers with a result shaped like Claude Code's --output-format json.
import fs from 'node:fs';
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args, input }) + '\n');
  const mode = process.env.FAKE_CLAUDE_MODE || 'ok';
  if (mode === 'crash') { process.stderr.write('Invalid API key · Please run /login'); process.exit(1); }
  const schema = JSON.parse(args[args.indexOf('--json-schema') + 1]);
  const keys = Object.keys(schema.properties);
  const structured = keys.includes('leads') ? { leads: [{ company: 'Beta Corp', domain: 'beta.io', first_name: 'Sam', last_name: 'Lee', title: 'CEO', email: '', linkedin_url: '', fit: 'x', hook: 'Launched v2', source_url: 'https://beta.io' }] }
    : { answer: 'ok' };
  const out = { type: 'result', subtype: mode === 'error' ? 'error_max_turns' : 'success', is_error: mode === 'error', result: mode === 'error' ? 'Reached max turns' : JSON.stringify(structured),
    total_cost_usd: 0.12, usage: { server_tool_use: { web_search_requests: 4 } } };
  if (mode === 'ok') out.structured_output = structured;
  process.stdout.write(JSON.stringify(out));
});
