# Live ER link: server setup

GitHub Pages can't store anything, so the live link needs a small database. Until one is connected the app runs in demo mode: the link opens only in the same browser on the same phone.

1. Create a Supabase project. For real patients it must be on a plan with a signed business associate agreement (BAA). HHS treats a host as a business associate even when it holds only encrypted data and no key.
2. Open the SQL editor, paste all of `ed_links.sql`, and run it.
3. Copy the project URL and the public `anon` key into `ed/config.js`. Never put the `service_role` key there.
4. Test with made-up data: turn the link on in the app, open it on a second phone, log a pain score, and check that the second phone updates within a minute.

## How it protects the patient

- The phone encrypts everything (AES-256-GCM). The key is after the `#` in the link, which browsers don't send to servers.
- The link itself is the key. Anyone holding the card can read the page, as with a paper medical ID. A lost card is handled with "My card was lost" in the app, which blocks the old link for good.
- A card service such as Dot stores the full link in its own account, so it could open the page. A blank NFC tag written directly from a phone avoids that.
- The page shows a nickname and age, never a birthday, address, record number or photo.

## Still needed before real patients

- Real care team sign-in. The setup code in the prototype is shared and visible in the public source, so "set by" is not proof of who entered a dose.
- Patient accounts. The right to update or turn off a link lives only on the phone that made it, so a lost phone can't do either.
- Rate limits on the public functions, and a deletion schedule for old links.
- Legal, security and clinical review.
