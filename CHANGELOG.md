# Changelog

All notable changes to autogtm are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Run on a Claude subscription instead of an API key: `AUTOGTM_LLM=claude-code` with `CLAUDE_CODE_OAUTH_TOKEN` runs every AI step through Claude Code (`claude -p`). The Docker image includes Claude Code.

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
