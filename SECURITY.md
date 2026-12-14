# Security policy

## Supported versions

autogtm is pre-1.0. Security fixes are released for the latest minor version only.

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's [private vulnerability reporting](https://github.com/emergentai/autogtm/security/advisories/new) ("Report a vulnerability" under the repository's Security tab).

Include the affected version, a description of the issue and its impact, and steps to reproduce it. You should get a reply within a week, and credit in the advisory unless you'd rather not.

## Running autogtm safely

autogtm holds credentials that can send email as you, and a list of people you've contacted.

- **Set a strong `AUTOGTM_API_KEY`** (`autogtm init` makes one). It is the only credential for the dashboard, API and MCP. The server refuses to listen on a public address without one.
- **Serve over HTTPS.** Session cookies are marked `Secure` when `AUTOGTM_BASE_URL` is `https://`.
- **Use app passwords** scoped to dedicated outbound inboxes, not your main account's password.
- **Keep `.env` and the data folder private** and out of git (both are in `.gitignore`).
- Replies from prospects are untrusted input. They are only shown, classified and drafted against; the model that reads them has no tools, and nothing is sent without your approval unless you turn on `AUTOGTM_AUTO_REPLY`.
- Website research refuses private and internal network addresses, including after redirects.
