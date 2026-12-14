# Configuration

autogtm reads its configuration from environment variables. Secrets (the API keys and inbox passwords) never go into the database. `autogtm init` prints a starter `.env`; run with `node --env-file=.env bin/autogtm.js serve`.

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Your Claude API key, for research, writing and reply triage. |
| `CLAUDE_CODE_OAUTH_TOKEN` | — | Instead of an API key: a Claude subscription token from `claude setup-token`. autogtm then runs Claude Code (`claude -p`) for every AI step. |
| `AUTOGTM_LLM` | `api` if `ANTHROPIC_API_KEY` is set, else `claude-code` if `CLAUDE_CODE_OAUTH_TOKEN` is | `api` or `claude-code`. |
| `AUTOGTM_CLAUDE_BIN` | `claude` | Path to the Claude Code binary, for `AUTOGTM_LLM=claude-code`. |
| `AUTOGTM_API_KEY` | — | Signs you in to the dashboard and authenticates the REST API and MCP (`Authorization: Bearer ...`). Required unless the server only listens on localhost. |
| `AUTOGTM_BASE_URL` | `http://localhost:8080` | The public address of the server. Unsubscribe links use it, so it must be reachable from the internet before real sending. |
| `AUTOGTM_INBOXES` | `[]` | JSON array of sending inboxes: `[{"email":"...","password":"...","name":"..."}]`. Optional per inbox: `user`, `smtpHost` (default `smtp.gmail.com`), `smtpPort` (465), `imapHost` (`imap.gmail.com`), `imapPort` (993), `dailyCap` (30). |
| `AUTOGTM_DRY_RUN` | off | `on` logs each email instead of sending it. |
| `AUTOGTM_DAILY_BUDGET_USD` | `5` | Hard cap on Claude spend per UTC day. Calls past it fail with a clear message, and resume the next day. With `claude-code`, spend is what the same work would cost on the API; the cap then limits how much of your subscription autogtm uses. |
| `AUTOGTM_MODEL` | `claude-opus-5-5` | The Claude model for every task. |
| `AUTOGTM_AUTO_REPLY` | off | `on` sends drafted answers to interested prospects without waiting for you. |
| `AUTOGTM_GUESS_EMAILS` | on | When research finds a person but no published address, guess `first.last@domain` (only for domains that accept mail). `off` skips those people instead. Guessed addresses bounce more often; the bounce breaker pauses a campaign above 5%. |
| `AUTOGTM_DATA` | `./autogtm-data` | Folder for the SQLite database. |
| `PORT` / `AUTOGTM_HOST` | `8080` / `127.0.0.1` | Where the server listens. The Docker image listens on `0.0.0.0`. |
| `AUTOGTM_WORKER` | on | `off` runs the dashboard and API without sending or reading inboxes (for a second, read-only process). |
| `AUTOGTM_TICK_SECONDS` | `60` | How often the worker sends and checks inboxes. |
| `AUTOGTM_POLL_MINUTES` | `5` | How often inboxes are checked for replies. |
| `AUTOGTM_MIN_GAP_MINUTES` | `4` | Minimum time between two emails from one inbox. A random extra of up to the same again is added each time. |
| `AUTOGTM_SECRET` | derived from the API key | Signs unsubscribe links and sessions. Set it if you want to rotate the API key without breaking links already sent. |
| `AUTOGTM_CLIENT_IP_HEADER` | — | Behind a proxy, the header with the real client address (Fly: `fly-client-ip`), for sign-in rate limits. |

## Settings kept in the database

Set these in the dashboard (Settings), with `autogtm sender ...`, or with the `update_account` tool:

| Setting | Used for |
|---|---|
| Sender name, title, company | Signature |
| Postal address | Footer of every cold email (required by CAN-SPAM and CASL) |
| Booking link | Offered in drafted answers to interested prospects |
| Time zone, start hour, end hour | The sending window: weekdays, 9:00–17:00 in `America/Toronto` by default |
| Do-not-contact list | Emails or whole domains never to contact |
