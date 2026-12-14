# Compliance

This is a summary to help you decide, not legal advice. You are responsible for following the laws that apply to you and the people you email.

## What autogtm does in every cold email

- Sends from a real person's address, with their name and company in the signature.
- Includes your postal address, which you must set before anything is sent.
- Includes an unsubscribe link and one-click `List-Unsubscribe` headers, and honours any opt-out, whether by link or by reply, immediately and for good.
- Uses subject lines written from the email's actual content (the prompts forbid clickbait).

## United States: CAN-SPAM

Cold email to businesses is allowed if it isn't deceptive, identifies the sender, includes a postal address and a working opt-out, and honours opt-outs within 10 business days. autogtm covers the mechanics; keep the content honest.

## Canada: CASL

CASL needs consent before a commercial email. *Implied* consent covers a business address that the person published (on their site, a directory, a conference page) without saying they don't want unsolicited email, **when your message is relevant to their role**. Find leads whose addresses are published where you can, keep targeting tied to the role, and keep the source URL autogtm records for each lead. Guessed addresses (`AUTOGTM_GUESS_EMAILS`) are not published, so for Canadian recipients consider turning guessing off.

## European Union and United Kingdom

GDPR applies to business contact data. Cold B2B email can rely on *legitimate interest* in many cases, but some countries (Germany in particular) require prior consent even for B2B email. Store only what you need, honour objections, and be ready to say where you got someone's data: autogtm keeps the source URL per lead. If you target the EU, take advice first, or exclude it in the campaign's geography.

## Deleting someone's data

To erase a person, delete their lead row (`DELETE FROM leads WHERE email = '...'` removes their emails and replies with it) and keep their address on the do-not-contact list, which is allowed and is what keeps the opt-out honoured. A delete command is on the roadmap.
