// The command line. `serve` runs the server; everything else works directly on the local data folder.
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
import { createApp, serve, VERSION } from './server.js';

const HELP = `autogtm ${VERSION}: open-source AI outbound

Usage: autogtm <command> [options]

Server
  serve                          Run the dashboard, API, MCP endpoint and the sending worker
  init                           Print a starter .env with a fresh API key

Setup
  research <website>             Research your company and create three draft campaigns
  sender --name .. --title .. --company .. --postal-address .. --booking-url .. --timezone ..
  blacklist <email|domain>...    Never contact these
  status                         Profile, inboxes, totals, spend, and what blocks sending
  check-domains [domain...]      Check sending domains have MX, SPF, DKIM and DMARC right

Campaigns
  campaigns                      List campaigns
  find <campaign> [--count 10]   Find prospects for a campaign with web research
  write <campaign>               Write emails for the campaign's new leads
  show <campaign>                Leads and their emails
  start <campaign>               Start sending (real email to real people)
  pause <campaign> | --all       Stop sending
  autopilot <campaign> --leads-per-day 100 [--auto-send]
                                 Find and write this many new leads a day (0 turns it off)

Replies
  replies [--status drafted]     Replies and their triage
  reply <reply-id> [--body ".."] Send the drafted answer, or your own
  tick                           Send what's due and check inboxes now

Configuration is read from the environment: see docs/configuration.md.`;

function parse(argv) {
  const args = [], opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) opts[key] = true; else { opts[key] = next; i++; }
    } else args.push(a);
  }
  return { args, opts };
}

const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));

function pickCampaign(app, ref) {
  if (!ref) throw new Error('Name a campaign (id, or a number from `autogtm campaigns`)');
  const list = app.store.campaigns();
  const c = list.find((x) => x.id === ref) || list[Number(ref) - 1] || list.find((x) => x.name.toLowerCase() === String(ref).toLowerCase());
  if (!c) throw new Error(`No campaign "${ref}"`);
  return c.id;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const { args, opts } = parse(argv);
  const cmd = args.shift();
  if (!cmd || cmd === 'help' || opts.help) return out(HELP);
  if (cmd === 'version' || opts.version) return out(VERSION);
  if (cmd === 'init') {
    return out(`# autogtm configuration. Keep this file out of git.
AUTOGTM_API_KEY=${randomBytes(24).toString('base64url')}
ANTHROPIC_API_KEY=
# Or use your Claude subscription instead (token from \`claude setup-token\`):
# CLAUDE_CODE_OAUTH_TOKEN=
AUTOGTM_BASE_URL=http://localhost:8080
AUTOGTM_DAILY_BUDGET_USD=5
# Your sending inboxes (Google Workspace app passwords by default):
AUTOGTM_INBOXES=[{"email":"you@outbound-domain.com","password":"xxxx xxxx xxxx xxxx","name":"Your Name"}]
# Send nothing, log instead, while you try it out:
AUTOGTM_DRY_RUN=on`);
  }

  const config = loadConfig(env);
  if (cmd === 'serve') {
    if (opts.port) config.port = Number(opts.port);
    if (opts.host) config.host = opts.host;
    serve(config);
    return;
  }

  const app = createApp(config);
  const { ops, store } = app;
  try {
    switch (cmd) {
      case 'status': return out(ops.get_account());
      case 'research': {
        if (!args[0]) throw new Error('Usage: autogtm research <website>');
        console.error(`Researching ${args[0]}...`);
        const r = await app.agent.createAccount(args[0]);
        out(`${r.profile.company_name}: ${r.profile.summary}\n\nCampaigns:\n${r.campaigns.map((c, i) => `  ${i + 1}. ${c.name}: ${c.segment}`).join('\n')}`);
        return;
      }
      case 'sender': {
        const keys = { name: 'name', title: 'title', company: 'company', postalAddress: 'postal_address', bookingUrl: 'booking_url', timezone: 'timezone', startHour: 'start_hour', endHour: 'end_hour' };
        const patch = {};
        for (const [k, v] of Object.entries(keys)) if (opts[k] !== undefined) patch[v] = /hour/.test(v) ? Number(opts[k]) : opts[k];
        return out(ops.update_account(patch).sender);
      }
      case 'blacklist': return out(ops.update_account({ blacklist_add: args }));
      case 'campaigns': {
        const list = ops.list_campaigns();
        if (!list.length) return out('No campaigns yet. Start with: autogtm research <your website>');
        return out(list.map((c, i) => `${i + 1}. ${c.name} [${c.status}] ${c.id}\n   leads ${c.stats.leads} · sent ${c.stats.sent} · replied ${c.stats.replied} · interested ${c.stats.interested}`).join('\n'));
      }
      case 'find': {
        const id = pickCampaign(app, args[0]);
        console.error('Researching prospects (a few minutes)...');
        const r = await app.agent.findLeads(id, Number(opts.count || 10));
        return out(`Added ${r.added.length} leads${r.skipped.length ? `, skipped ${r.skipped.length}` : ''}:\n${r.added.map((l) => `  ${l.first_name} ${l.last_name}, ${l.title} at ${l.company} <${l.email || 'no email'}>${l.email_source === 'guessed' ? ' (guessed)' : ''}`).join('\n')}`);
      }
      case 'write': {
        const r = await app.agent.writeEmails(pickCampaign(app, args[0]));
        return out(`Wrote emails for ${r.written} leads${r.failed.length ? `; ${r.failed.length} failed` : ''}.`);
      }
      case 'show': {
        const m = ops.get_messaging({ campaign_id: pickCampaign(app, args[0]), limit: Number(opts.limit || 50) });
        return out(m.leads.map((l) => `== ${l.name}, ${l.title} at ${l.company} <${l.email || '-'}> [${l.status}]\n${l.emails.map((e) => `-- step ${e.step + 1} [${e.status}]${e.subject ? `\nSubject: ${e.subject}` : ''}\n${e.body}`).join('\n')}`).join('\n\n') || 'No leads yet.');
      }
      case 'start': { const r = ops.start_campaign({ campaign_id: pickCampaign(app, args[0]) }); return out(`Started "${r.campaign.name}": ${r.queued} prospects queued.`); }
      case 'pause': return out(opts.all ? (ops.pause_campaign({ all: true }), 'Paused all campaigns.') : `Paused "${ops.pause_campaign({ campaign_id: pickCampaign(app, args[0]) }).name}".`);
      case 'replies': return out(ops.list_replies({ status: opts.status }).map((r) => `${r.id} [${r.status}] ${r.intent || '?'} from ${r.from_email}: ${r.summary || r.body.slice(0, 100)}${r.draft ? `\n   draft: ${r.draft.replace(/\n/g, ' ').slice(0, 200)}` : ''}`).join('\n') || 'No replies yet.');
      case 'reply': { const r = await ops.send_reply({ reply_id: args[0], body: typeof opts.body === 'string' ? opts.body : undefined }); return out(`Sent to ${r.from_email}.`); }
      case 'tick': return out(await app.agent.tick(undefined, { force: true }));
      case 'check-domains': {
        const results = await ops.check_domains({ domains: args });
        if (!results.length) return out('No sending inboxes configured (AUTOGTM_INBOXES), and no domains given.');
        return out(results.map((r) => `${r.ok ? 'OK  ' : 'FIX '} ${r.domain}\n${r.checks.map((c) => `  ${c.ok ? '✓' : '✗'} ${c.name}: ${c.detail}`).join('\n')}`).join('\n\n'));
      }
      case 'autopilot': {
        const c = ops.update_campaign({ campaign_id: pickCampaign(app, args[0]), auto_leads_per_day: Number(opts.leadsPerDay ?? 0), auto_send: !!opts.autoSend });
        return out(c.auto_leads_per_day ? `Autopilot on for "${c.name}": ${c.auto_leads_per_day} new leads a day, ${c.auto_send ? 'sent without review' : 'drafts wait for your approval'}. Runs while the campaign is active and the server is up.` : `Autopilot off for "${c.name}".`);
      }
      default: throw new Error(`Unknown command "${cmd}". Run autogtm help.`);
    }
  } finally { app.close(); }
}
