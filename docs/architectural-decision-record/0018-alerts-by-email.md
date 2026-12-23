---
status: accepted
---

# Alerts by email, sent through email-platform, for problems that last

Lookout only showed problems to someone looking at it. The PRD left alerts out of v1 and v1.1; the operator now wants an email when something needs them, without being flooded by it.

**Sending.** Lookout posts to `POST /v1/messages` on an [email-platform](https://github.com/adrianeyre/email-platform) server, with its `lookout-alert` template. It holds no SMTP settings and no HTML: how an Alert looks is changed there. `LOOKOUT_EMAIL_URL` and `LOOKOUT_EMAIL_API_KEY` are operator config, set together or not at all. The URL must be https, or on this machine, because the key is sent to it. Redirects are not followed.

**Choosing.** Settings has an **Alerts** Widget: the address, and each kind of Alert on or off. They are kept in `alerts.json` in `LOOKOUT_DATA_DIR`, so they are the same in every browser. With no address, nothing is sent. "CPU busy" and "Back to normal" start off.

**What counts as a problem** is narrower than Flagged. A Container that exits with a signal's code (130, 137, 143) was stopped by someone, so it is no news, unless the kernel killed it for lack of memory. Disk, memory and CPU count at red only, and CPU as a five-minute average.

**Not sending too much.** These rules are fixed rather than settings, so there is nothing to tune before Alerts are bearable:

- A problem must last before it is sent: 5 minutes for a Container, a website or Docker, 10 for a disk or a certificate, 15 for memory, 30 for CPU. A website must also fail at least two checks.
- Each problem is sent once, however long it lasts.
- It is over only after 5 minutes without it, and a percentage only once it is below amber. So one that flaps stays one problem.
- The same problem is sent at most once in 6 hours, however often it comes back.
- Everything due goes in one email, which waits up to 2 minutes for problems about to be due. There are at least 15 minutes between emails.

What has been sent is kept in `alerts-state.json`, so a restart or an upgrade does not send it again. A problem not sent yet starts its wait again after a restart, because much is briefly wrong while a Host boots.

**When sending fails**, the same email is tried again with the same `Idempotency-Key`, after 1 minute, then 2, up to an hour apart. Settings shows why the latest one failed.

## Considered options

- **SMTP from Lookout:** another dependency, credentials for a mail account in a Container with access to Docker, and a second place to design emails.
- **ntfy, Discord or webhooks:** not asked for. A second channel would sit behind `SendAlert` (`apps/server/src/alerts/mailer.ts`).
- **A daily digest:** too late for a website that is down.

## Consequences

- Lookout now makes requests beyond the Host, but only to the server the operator named. An Alert holds the Host's name, Container names, Hosted Site URLs and mount points, so whoever runs that server and the mailbox can read them.
- Lookout cannot tell anyone that it, the Host or the email server is down. That needs something outside the Host ([ADR-0002](./0002-single-host-only.md)).
- Whoever is signed in can change the address, as they can already see everything an Alert holds. They cannot change the server or read the key: the API only says whether they are set.
