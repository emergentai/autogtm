# Contributing to autogtm

Thanks for helping. Bug reports, docs fixes and features are all welcome, and small fixes don't need an issue first.

## Ways to help

- **Report a bug.** Use the [bug report template](https://github.com/emergentai/autogtm/issues/new?template=bug_report.md). Remove email addresses and anything private from logs.
- **Improve the prompts.** Better emails and better lead research help everyone. Changes to `src/prompts.js` should come with before/after examples in the pull request.
- **Add a provider.** Another sending provider, CRM export or LLM provider: open an issue describing it first, so we can agree on the shape.
- **Improve the docs.** If something confused you, it will confuse the next person.

Security issues go through private reporting instead: see [SECURITY.md](SECURITY.md).

## Development setup

Requires Node.js 22.13 or later.

```bash
git clone https://github.com/emergentai/autogtm.git
cd autogtm
npm install
npm test
```

The test suite never calls Claude, sends email or touches the network: `test/helpers.js` has fakes for the model, SMTP/IMAP, DNS and websites.

To try the app without sending anything, run it in dry run:

```bash
node bin/autogtm.js init > .env    # then add ANTHROPIC_API_KEY
node --env-file=.env bin/autogtm.js serve
```

## Conventions

- Plain JavaScript ES modules with JSDoc where it helps; no build step, no framework in the dashboard.
- Few dependencies. Runtime dependencies today: the Anthropic SDK, nodemailer, imapflow and mailparser. Ask before adding one.
- A bug fix comes with a test that fails without it.
- User-facing text is plain and short.
- Update `CHANGELOG.md` under `[Unreleased]` for user-visible changes.
