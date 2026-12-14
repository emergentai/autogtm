# Deliverability

Cold email only works if it lands in the inbox. autogtm sends slowly and plainly, but most of deliverability is set up once, outside it.

## Before the first campaign

1. **Use a separate domain.** Buy a lookalike such as `tryacme.com` or `acme.co` and point its website at your main site. If outbound hurts its reputation, your main domain's email (invoices, support, hiring) is unaffected.
2. **Authenticate it.** In Google Workspace, add the domain, then set up [SPF](https://support.google.com/a/answer/10685031), [DKIM](https://support.google.com/a/answer/174124) and a [DMARC](https://support.google.com/a/answer/2466580) record (start with `p=none`).
3. **Create one to three inboxes on it**, as real people (`sam@`, not `sales@`), with a name, photo and signature.
4. **Warm them up.** For two weeks, send and answer a few normal emails a day from each. autogtm then starts each new inbox at 5 cold emails a day and adds 5 a day up to its `dailyCap` (30 by default). Keep `dailyCap` at 30–50 for Google Workspace.
5. **Create an app password** for each inbox (Google Account → Security → 2-Step Verification → App passwords) and add it to `AUTOGTM_INBOXES`.

## What autogtm does for you

- Plain-text emails without links, images, tracking pixels or attachments.
- Working hours on weekdays only, with random gaps between sends.
- One inbox and one thread per prospect, so follow-ups read as a conversation.
- `List-Unsubscribe` and one-click unsubscribe headers, which Gmail and Yahoo require of bulk senders.
- Stops on any reply, honours opt-outs for good, and pauses a campaign whose bounce rate passes 5%.

## Watch

- **Bounces** above 2–3%: research is guessing too many addresses. Set `AUTOGTM_GUESS_EMAILS=off`, or check the domain's catch-all setting.
- **Replies** below 1%: the targeting or the hook is off. Narrow the segment or change the angle before sending more.
- [Google Postmaster Tools](https://postmaster.google.com/) for your outbound domain's reputation.
