# Changelog

All notable changes to autogtm are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-14

### Added

- Run on a Claude subscription instead of an API key: `AUTOGTM_LLM=claude-code` with `CLAUDE_CODE_OAUTH_TOKEN` runs every AI step through Claude Code (`claude -p`). The Docker image includes Claude Code.
- Email verification before use (`AUTOGTM_VERIFIER`: Reoon or MillionVerifier) and an email finder for unpublished addresses (`AUTOGTM_FINDER`: Icypeas). Each lead records how its address was found and checked.
- CASL mode (on by default): Canadian prospects only at addresses they published, with the page recorded.
- Autopilot: a daily lead target per campaign, topped up every 30 minutes, with drafts awaiting approval unless `auto_send` is on.
- `autogtm check-domains`, `GET /api/v1/domains` and the `check_domains` MCP tool: MX, SPF, DKIM and DMARC checks for sending domains, also shown in Settings.

### Changed

- Slower inbox ramp: 5 a day, +5 every 3 days, default cap 25 (was +5 a day to 30).
- The bounce breaker pauses campaigns above 3% (was 5%; `AUTOGTM_MAX_BOUNCE_PCT`).
- The footer names the business and website, as CASL requires.
- Lead batches skip excluded and duplicate companies without counting them toward the batch size.

## [0.1.0] - 2026-12-14

First release.

- Company research from a website: profile, offer and three target segments as draft campaigns.
- Lead research with Claude and web search: company, person, title, published or guessed email (MX-checked), a recent hook and its source.
- Personal first emails and two threaded follow-ups per lead.
- Sending from your own SMTP inboxes (Google Workspace defaults): weekday working hours, random gaps, per-inbox ramp and daily caps, per-campaign limits.
- Reply handling over IMAP: thread matching, bounce detection, AI triage, drafted answers for approval (or automatic with `AUTOGTM_AUTO_REPLY`).
- Compliance: postal address and unsubscribe link in every email, one-click `List-Unsubscribe`, a do-not-contact list, a 5% bounce breaker.
- Daily AI budget cap.
- Dashboard, CLI, REST API (with OpenAPI) and MCP server.
- Docker image and Fly.io config.
