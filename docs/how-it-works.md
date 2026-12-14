# How it works

autogtm is one Node process: a web server (dashboard, REST API, MCP) and a worker that runs every minute. Everything it knows is in one SQLite file.

```
website ─► research ─► campaigns ─► find leads ─► write emails ─► you approve ─► send ─► replies ─► triage ─► you answer
             Claude      (segments)    Claude +        Claude                    SMTP     IMAP      Claude
                                       web search
```

## The pipeline

| Step | Code | What happens |
|---|---|---|
| Research | `agent.createAccount` | Reads your home, about and pricing pages (or, for sites that render in the browser, uses web search) and asks Claude for a profile: what you sell, the offer, benefits, proof, and three narrow target segments. Each segment becomes a draft campaign. |
| Find leads | `agent.findLeads` | Claude runs web searches for companies that fit the segment and, at each, the person with the right title, a specific recent *hook* (a launch, a hire, a post) and its source. It submits them through a strict tool schema. Domains already contacted, your own domain and the do-not-contact list are excluded. Emails are kept only if they're on the company's domain; otherwise `first.last@domain` is guessed when the domain accepts mail (MX lookup). |
| Write | `agent.writeEmails` | One structured call per lead: subject, a 50–90 word first email built on the hook, and two short follow-ups. Rules in `src/prompts.js`: plain text, no links, no hype words, one low-effort question. |
| Approve | dashboard / `start_campaign` | You read and edit. Launch assigns each lead one inbox (the least loaded) and schedules the first email. |
| Send | `agent.sendDue` | Each minute, within the sending window: at most one email per inbox, a 4–8 minute random gap per inbox, a per-campaign daily limit, and a per-inbox ramp (5 a day on the first day, +5 a day up to `dailyCap`). Follow-ups are scheduled from the previous send (3 then 5 days by default) and go as replies in the same thread (`In-Reply-To`, `References`, `Re:` subject). |
| Replies | `agent.pollReplies` | Reads new messages over IMAP since the last seen UID. Matches them to a lead by thread headers, then by sender. Unrelated mail is ignored and never stored. Any reply cancels the rest of that lead's sequence. Delivery failures mark the lead bounced. |
| Triage | `agent.triage` | Claude classifies the reply (interested, question, referral, not now, not interested, unsubscribe, out of office, other) and drafts an answer for the first three. Unsubscribe and not interested go on the do-not-contact list. Drafts wait for you unless `AUTOGTM_AUTO_REPLY=on`. |

## Safety rails

- **Budget.** Every Claude call is priced from its usage (tokens and web searches) and recorded per day. Calls fail once `AUTOGTM_DAILY_BUDGET_USD` is reached.
- **Bounce breaker.** After 20 contacts, a campaign whose bounce rate passes 5% pauses itself.
- **Broken inbox.** An SMTP authentication error stops the send loop instead of failing every queued email.
- **Refusals and fallbacks.** Requests use the API's server-side fallback, so a declined request is retried on a suitable model; a final refusal is an error, never an empty answer.
- **Prompt injection.** Reply text is wrapped and labelled as data in the triage prompt, and the model can only classify and draft: it has no tools, and sending is a separate step.

## Data model

`src/store.js` holds the schema. Main tables: `campaigns`, `leads` (unique by email across all campaigns), `messages` (one row per step per lead: `draft` → `scheduled`/`pending` → `sent`, or `cancelled`), `replies`, `suppressions` (emails and domains), `events` (an append-only activity log), `spend` (per day), and `inboxes` (sending pace and IMAP position).

## Code map

| File | |
|---|---|
| `src/agent.js` | The pipeline above |
| `src/prompts.js` | System prompts and JSON schemas |
| `src/llm.js` | Claude API calls: structured output, the web-search research loop, pricing, budget |
| `src/llm-claude-code.js` | The same two calls through Claude Code (`claude -p --json-schema`, with only WebSearch and WebFetch allowed for research), for subscriptions |
| `src/mailer.js` | SMTP (nodemailer), IMAP (imapflow), message composition, unsubscribe tokens, bounce parsing |
| `src/web.js` | Website reading (with private-network checks), MX checks, email guessing |
| `src/store.js` | SQLite |
| `src/server.js` | HTTP: dashboard, REST, MCP, unsubscribe pages, worker |
| `src/mcp.js` | MCP tools, shared with the REST API |
| `src/cli.js` | The command line |
| `site/` | The dashboard: plain HTML, CSS and JavaScript modules, no build step |
