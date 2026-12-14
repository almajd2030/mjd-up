# MJD Up — private pilot plan (remote, cross-network)

Goal: the same account on a phone and a computer, messaging and calling across different networks and
countries. Nothing below is activated. Every cost needs approval first.

## What the pilot needs

| Piece | Why | Status |
|---|---|---|
| One small server with a public address | both devices must reach the same backend | not deployed |
| A domain name | a publicly trusted certificate needs a name, not an IP | not bought |
| TLS certificate | https/wss for the app, mic and camera require a secure origin | free, automated (Let's Encrypt) |
| TURN relay (coturn) | calls between two different networks, especially mobile carriers behind CGNAT, cannot connect on STUN alone | not deployed, config path built and tested; with `WISAAL_TURN_SECRET` the server hands out short-lived signed relay credentials (coturn REST scheme, 1-hour TTL) instead of a shared password, tested against a local HMAC check |
| Push (FCM) | waking a closed app to ring | not created, needs a Google account |
| Android APK | the app on his phone | built, unverified on a device |
| PWA | install on Windows from the browser, no store | installability verified locally, not installed |

## Deployment shape

Recommended: one small VPS running the Node server, coturn, and Caddy or nginx for the certificate.
Everything on one machine keeps cost and moving parts down, and TURN needs UDP, which most free PaaS
tiers do not allow. Self-hosting at home is not viable for international callers: Egyptian consumer
connections are commonly behind carrier-grade NAT, so there is no public address to forward.

Cost, from the providers' own pages (fetched 13 Dec 2026):
- Hetzner Cloud, from €5.49–5.99 per month excluding VAT — https://www.hetzner.com/cloud
- DigitalOcean Droplets, from $4 per month — https://www.digitalocean.com/pricing/droplets
- Domain: varies by registrar and TLD. No figure given here because none was fetched; confirm at purchase.
- TLS: Let's Encrypt, free automated certificates — https://letsencrypt.org/
- FCM: listed as "No-cost" on the Firebase pricing page — https://firebase.google.com/pricing
- coturn: open source, no licence cost — https://github.com/coturn/coturn
The real variable is relay bandwidth: TURN relays call media. Rough figures at 1:1 audio (~50 kbps each
way) are tens of MB per hour; video at ~1 Mbps is roughly 1 GB per hour. A pilot with a handful of
calls stays inside any small plan's included traffic; heavy video calling would not.

## A useful side effect

With a real domain and a publicly trusted certificate, the app-scoped CA workaround disappears: the app
trusts the system store, no certificate is pinned, and there is no per-PC rebuild. The pinned-CA path
stays only for a LAN-only test.

## What is verified, and what is not

Verified locally, reproducible with `node tests/e2e.js` (40 checks):
- Text, voice notes, video, groups, private-chat enforcement on the server, media access control,
  push fan-out membership, caller card consent rules, WebRTC call with audio both ways, PWA
  installability criteria, ICE/TURN configuration delivery, and a call that still connects when a
  configured relay is unreachable.
- TLS: real validation proven with curl against the CA, and the whole suite passes over https.

Not verified anywhere yet:
- Two devices on two different networks. No cross-network call has been made.
- Any Android runtime behaviour: install, permissions, ringing, lock screen.
- Push arriving on a phone screen.
- A real TURN relay carrying media, and the cost of that traffic in practice.

## Three kinds of proof, kept separate

| Question | What proves it | State |
|---|---|---|
| Does the app install on a computer from the browser? | manifest name, 192/512 + maskable icons, standalone display, rtl, active service worker with a fetch handler, secure context — all asserted in the suite | verified locally in Chrome; never installed on Windows |
| Does a call or message reach a device on another network or country? | two devices on two networks, with a TURN relay carrying media | not tested at all; no second network exists here |
| Does an incoming call ring with the screen locked or the app backgrounded? | a physical phone, background and locked-screen runs, then a force-stop run | not tested at all; no device and no emulator (no /dev/kvm, no vmx/svm, 1 vCPU) |

## Hardening needed before even an invite-only internet deployment

Registration today is open to anyone who reaches the server, and the only rate limiting is what a
small box gives you by accident. That is acceptable on a LAN with synthetic data and not acceptable
on the internet. Concretely:

| Area | Needed | State |
|---|---|---|
| Who can join | invite-only registration: a server-issued single-use code, or a closed allow-list of numbers | implemented: `WISAAL_INVITE_ONLY=1`, single-use codes with expiry, and no HTTP path can create an administrator. The first admin is provisioned locally on the host (`tools/provision-admin.js`) with the server stopped; until then every registration is refused with 503. Tested defensively, including the unprovisioned state |
| Verified identity | phone verification needs an SMS provider (cost per message, an account, and a business entity in some countries). Until then: restricted synthetic invites, and the app must not imply numbers are verified | not implemented |
| Credentials | server secrets from the environment with no defaults, TLS via Let's Encrypt and auto-renewal, SSH keys only, no shared admin password, a documented rotation step | partly: TLS is in place; secrets and rotation are not |
| Abuse limits | rate limits per IP and per account on login, register, upload and call setup; upload size caps; per-user storage quota; a cap on concurrent calls per user | mostly: per-network limits on register and login, per-user limits on upload and call setup, 60 MB per-file cap, 200 MB per-account quota (all tested). Missing: a cap on concurrent calls per user, and a global bandwidth budget |
| Authorization tests | non-members cannot read, post, download media or receive pushes; caller-card links stay hidden from everyone not chosen; invites are single-use and admin-only; deletion removes the account, its sessions and its conversations | implemented: 40 functional checks and 15 security checks. Missing: a test for a revoked invite mid-session, and per-endpoint call-setup limits |
| Privacy | a written retention period, a delete-my-account path with an accurate scope, no message content in server logs, and end-to-end encryption of content | partly: deletion is implemented and tested. It removes the account, its sessions, its profile, the messages that account wrote and the files it uploaded; other people's messages stay, and a direct chat stays visible to the other person as a closed thread. The app states that scope before confirming, and says there are no backups in this build. Content is now end-to-end encrypted (X3DH + Double Ratchet for 1:1, sender keys for groups, sealed call signalling, ciphertext media); the server stores no plaintext and push carries no content. Still missing: a written retention period, log review, and the parts encryption does not cover (metadata, group membership, key storage on the device) which docs/E2EE.md lists. The implementation is unaudited. |

None of this is started. It is the list I would want closed before a stranger can reach the server.

## Cross-network test matrix for the pilot

1. Phone on mobile data calls the computer on a home network, audio only. Expect: connects via relay.
2. Same, video, 2 minutes. Record bytes relayed to price the traffic.
3. Phone on Wi-Fi in another country (or a VPN exit elsewhere) calls the computer. Expect: relay.
4. Incoming call with the phone's screen locked and the app in the background. Expect: rings, or a
   documented failure with the log that shows why.
5. Force-stop the app, then call it. Expect: no ring. This is the honest limit and the app says so.
6. Send text, voice and video between the two while roaming, and check they arrive after reconnect.

## Identity and privacy, unchanged by the pilot

Phone number in international format is the identity. The caller card shows a locally saved label, the
owner's self-declared name, the country-coded number, and only the links the owner chose to share with
that specific person, enforced on the server. No reverse lookup, no third-party enrichment, no address
book upload. Lock-screen content stays minimal: name and number, no links.
Not end-to-end encrypted. The server can read messages, and the app says so in Settings.

## The decisions needed before anything is switched on

1. Approve one VPS (≈ €5.49–5.99/month excl. VAT at Hetzner, or $4/month at DigitalOcean).
2. Approve one domain purchase (price at registrar).
3. Approve a Firebase project for push, which needs a Google account (no cost at this scale).
4. Confirm who holds the server credentials.
No public endpoint, tunnel, account or purchase happens before that.
