<p align="center"><img src="site/assets/mark.svg" alt="" width="64"></p>

<h1 align="center">autogtm</h1>

<p align="center"><b>Open-source AI outbound you run yourself.</b><br>
It researches your market, finds buyers, writes each one a personal email, sends from your own inboxes and sorts the replies.</p>

<p align="center">
  <a href="https://github.com/emergentai/autogtm/actions/workflows/ci.yml"><img src="https://github.com/emergentai/autogtm/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-16151a" alt="MIT"></a>
</p>

---

Hosted AI SDRs charge per email, send from inboxes you don't own, and keep your prospect data. autogtm does the same job on a $5 server: one Node process, one SQLite file, your Claude API key and your Google Workspace inboxes.

You give it your website. It works out what you sell and who buys it, proposes three target segments, and for each one:

1. **Finds buyers.** Claude searches the web for companies that fit, the right person at each, and a specific, recent reason to write to them now.
2. **Writes.** A short first email and two follow-ups per person, plain text, built on that reason. No templates with `{first_name}`.
3. **Waits for you.** You read the leads and emails, edit or drop any, then approve the campaign.
4. **Sends carefully.** From your inboxes, on weekdays in working hours, a few minutes apart, with new inboxes ramping from 5 a day. Follow-ups go in the same thread.
5. **Handles replies.** Every reply stops that person's sequence. Opt-outs and bounces are honoured for good. Interested people and questions get a drafted answer, with your booking link, for you to check and send.

Drive it from the dashboard, the command line, the REST API, or Claude through MCP.

## Quick start

Needs Node 22.13 or newer and either a [Claude API key](https://platform.claude.com/) or a Claude subscription through [Claude Code](#on-a-claude-subscription).

```sh
git clone https://github.com/emergentai/autogtm.git && cd autogtm
npm install
node bin/autogtm.js init > .env          # a fresh API key and the settings to fill in
# edit .env: ANTHROPIC_API_KEY, and later AUTOGTM_INBOXES
node --env-file=.env bin/autogtm.js serve
```

Open http://localhost:8080, sign in with the `AUTOGTM_API_KEY` from `.env`, and enter your website. `AUTOGTM_DRY_RUN=on` (the default in the starter `.env`) logs emails instead of sending them, so you can try the whole flow safely.

Or from a terminal:

```sh
autogtm research yourcompany.com     # profile + three draft campaigns
autogtm find 1 --count 10            # prospects for campaign 1
autogtm write 1                      # their emails
autogtm show 1                       # read them
autogtm sender --name "Sam Lee" --postal-address "1 Main St, Toronto ON" --booking-url https://cal.com/sam
autogtm start 1                      # send
```

## From Claude

autogtm serves MCP at `/mcp`. In Claude Code:

```sh
claude mcp add --transport http autogtm https://your-server/mcp --header "Authorization: Bearer $AUTOGTM_API_KEY"
```

Then ask: *"Set up outbound for emergentai.ca, find 10 leads for the best segment and show me the emails."* Claude can research, find leads, write and report on results, and is told never to start sending without your go-ahead. [Tools](docs/mcp.md).

## On a Claude subscription

Instead of an API key, autogtm can run [Claude Code](https://code.claude.com) headless (`claude -p`) signed in to your Claude Pro or Max plan, so research and writing count against your subscription rather than a per-call bill:

```sh
claude setup-token                      # prints a long-lived token for your subscription
AUTOGTM_LLM=claude-code CLAUDE_CODE_OAUTH_TOKEN=... autogtm serve
```

It's slower (each step starts a Claude Code process) and shares your plan's usage limits with your own Claude use. The daily budget still applies, counted at what the same work would cost on the API. Suited to personal and experimental use; for a team or a business running at volume, use an API key. The Docker image includes Claude Code.

## Autopilot

Set a campaign's daily lead target and autogtm keeps the pipeline full: every 30 minutes it finds a batch of new prospects, verifies their addresses and writes their emails, until the day's target is met. New emails wait for your approval unless you turn on sending without review.

```sh
autogtm autopilot "Accounting firms" --leads-per-day 40
```

## Sending from your own inboxes

Use a separate domain for outbound (`yourcompany.co` or `tryyourcompany.com`, not your main domain), with SPF, DKIM and DMARC set up, and give each inbox a couple of weeks of light use before campaigns. Then create a [Google app password](https://support.google.com/accounts/answer/185833) for each inbox and list them:

```sh
AUTOGTM_INBOXES='[{"email":"sam@tryacme.com","password":"abcd efgh ijkl mnop","name":"Sam Lee"}]'
```

Any SMTP and IMAP provider works: add `smtpHost`, `smtpPort`, `imapHost` and `imapPort`. [Deliverability guide](docs/deliverability.md).

## Deploy

One small machine and a volume. A [Dockerfile](Dockerfile) and a [Fly.io config](deploy/fly.example.toml) are included; it costs about $3–5 a month on Fly. See [deploy/FLY.md](deploy/FLY.md).

## What it costs to run

On a Claude subscription, the AI is covered by your plan. With an API key, the AI is the main cost. With the default model (Claude Opus 5.5) a 10-lead search is roughly $0.20–0.60, mostly web searches at $0.01 each. Writing a three-email sequence is about $0.01 per lead, and sorting a reply less than that. `AUTOGTM_DAILY_BUDGET_USD` (default $5) is a hard daily cap. Sending is free: it's your own inboxes.

## Rules it follows

- Nothing is sent until you approve a campaign. `Pause everything` stops it all at once.
- Every email carries your postal address and a one-click unsubscribe link (`List-Unsubscribe`), as CAN-SPAM and Canada's CASL require. Opt-outs, "no thanks" replies and bounces are added to a do-not-contact list that every later search and send checks.
- Addresses are verified before use when a verifier is set (`AUTOGTM_VERIFIER`), and a campaign pauses itself if more than 3% of contacted prospects bounce.
- Canadian prospects are only emailed at addresses they published themselves (CASL implied consent), with the page recorded.
- No tracking pixels or rewritten links. They hurt deliverability, and replies are the only signal that matters.
- Each prospect hears from one inbox, in one thread.

You are responsible for complying with the anti-spam law where you and your prospects are. Cold email to business addresses is legal in most places when it is relevant to the person's role, honest and easy to stop; it is not in some (much of the EU requires consent for some recipients). See [docs/compliance.md](docs/compliance.md).

## Docs

- [How it works](docs/how-it-works.md): the pipeline, the data model, the prompts
- [Configuration](docs/configuration.md): every environment variable
- [Deliverability](docs/deliverability.md): domains, warm-up, limits
- [MCP tools](docs/mcp.md) and the [REST API](docs/api.md)
- [Compliance](docs/compliance.md)

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

MIT. Made by [Emergent AI](https://emergentai.ca), who use it for their own outbound.
