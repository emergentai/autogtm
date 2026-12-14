# Compliance

This is a summary to help you decide, not legal advice. You are responsible for following the laws that apply to you and the people you email.

## What autogtm does in every cold email

- Sends from a real person's address, with their name and company in the signature.
- Includes your postal address, which you must set before anything is sent.
- Includes an unsubscribe link and one-click `List-Unsubscribe` headers, and honours any opt-out, whether by link or by reply, immediately and for good.
- Uses subject lines written from the email's actual content (the prompts forbid clickbait), and never a fake "Re:" on a first email.
- Names your business and website in the footer along with the postal address.
- Records where each lead was found: the page for the hook and, for published addresses, the page that shows the address.

## United States: CAN-SPAM

Cold email to businesses is allowed if it isn't deceptive, identifies the sender, includes a postal address and a working opt-out, and honours opt-outs within 10 business days. autogtm covers the mechanics; keep the content honest.

## Canada: CASL

CASL needs consent before a commercial email. *Implied* consent covers a business address that the person published (on their site, a directory, a conference page) without saying they don't want unsolicited email, **when your message is relevant to their role**. The Federal Court of Appeal (*CompuFinder*, 2020) and the CRTC have held that the sender must prove each element, and that addresses from third-party directories or data vendors don't qualify.

autogtm enforces this by default (`AUTOGTM_CASL=on`): a prospect in Canada (country `CA`, or a `.ca` domain) gets an email only at an address Claude found published on their own company's site or their own profile, and the page is stored with the lead. Finder and guessed addresses are never used for Canadians. Every email names the business, its mailing address and website, and carries an unsubscribe that works for at least 60 days; opt-outs are applied immediately (CASL allows 10 business days). Penalties reach $10M per violation for a business, so take advice if you are unsure.

## European Union and United Kingdom

GDPR applies to business contact data. Cold B2B email can rely on *legitimate interest* in many cases, but some countries (Germany in particular) require prior consent even for B2B email. Store only what you need, honour objections, and be ready to say where you got someone's data: autogtm keeps the source URL per lead. If you target the EU, take advice first, or exclude it in the campaign's geography.

## Deleting someone's data

To erase a person, delete their lead row (`DELETE FROM leads WHERE email = '...'` removes their emails and replies with it) and keep their address on the do-not-contact list, which is allowed and is what keeps the opt-out honoured. A delete command is on the roadmap.
