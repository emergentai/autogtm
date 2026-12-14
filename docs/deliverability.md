# Deliverability

Cold email only works if it lands in the inbox. autogtm sends slowly and plainly, but most of deliverability is set up once, outside it.

## Before the first campaign

1. **Use a separate domain.** Buy a lookalike such as `tryacme.com` or `acme.co` and point its website at your main site. If outbound hurts its reputation, your main domain's email (invoices, support, hiring) is unaffected.
2. **Authenticate it.** In Google Workspace, add the domain, then set up [SPF](https://support.google.com/a/answer/10685031), [DKIM](https://support.google.com/a/answer/174124) and a [DMARC](https://support.google.com/a/answer/2466580) record (start with `p=none`).
3. **Create one to three inboxes on it**, as real people (`sam@`, not `sales@`), with a name, photo and signature.
4. **Warm them up.** For two weeks, send and answer a few normal emails a day from each. autogtm then starts each new inbox at 5 cold emails a day and adds 5 every 3 days up to its `dailyCap` (25 by default). Keep Google Workspace inboxes at 15–30 cold emails a day; for more volume add inboxes and domains (2–3 inboxes per domain), not sends per inbox.
6. **Check it.** `autogtm check-domains` (or Settings in the dashboard) confirms MX, SPF, DKIM and DMARC for every sending domain.
7. **Verify addresses.** Set `AUTOGTM_VERIFIER` so every address is checked before it is written to. Bounces are what burn domains.
5. **Create an app password** for each inbox (Google Account → Security → 2-Step Verification → App passwords) and add it to `AUTOGTM_INBOXES`.

## What autogtm does for you

- Plain-text emails without links, images, tracking pixels or attachments.
- Working hours on weekdays only, with random gaps between sends.
- One inbox and one thread per prospect, so follow-ups read as a conversation.
- `List-Unsubscribe` and one-click unsubscribe headers, which Gmail and Yahoo require of bulk senders.
- Stops on any reply, honours opt-outs for good, and pauses a campaign whose bounce rate passes 3%.
- With a verifier, writes only to addresses that verify; unconfirmable guesses at catch-all domains are dropped.

## Watch

- **Bounces** above 2%: set a verifier if you haven't, keep `AUTOGTM_SEND_CATCH_ALL` off, or turn guessing off.
- **Warmup pools**: not needed and not recommended. Reports from December 2026 link Google Workspace suspensions to automated warmup networks; warm new inboxes with real conversations.
- **Replies** below 1%: the targeting or the hook is off. Narrow the segment or change the angle before sending more.
- [Google Postmaster Tools](https://postmaster.google.com/) for your outbound domain's reputation.
