# وصال (Wisaal) — private messaging prototype

A working, private prototype of a phone-number messaging app with text, voice notes, video and
photo attachments, real WebRTC calls, private 1:1 conversations and deliberately created groups.
Arabic UI, RTL, original identity. No WhatsApp branding, no third-party accounts, no paid services.

## Run it

    cd /downloads/wisaal
    node tools/provision-admin.js --data data --phone +201000000099 --name Admin --password 'a-long-password'
    PORT=8791 node server/index.js        # serves the web app and the API on one port
    # open http://127.0.0.1:8791 in two separate browser profiles (or two phones)

The server refuses **every** registration until an administrator has been provisioned locally with
that command, on purpose: a stranger who reaches the box first must not be able to claim it. Provision
with the server stopped. Use test numbers only, for example +20 100 000 0001.

## Run the automated proof

    bash tests/run-all.sh                 # provisions a temp admin, starts the server, runs both suites

That runs 29 protocol checks (`tests/crypto.js`), 45 functional checks (`tests/e2e.js`) and 29 security checks (`tests/security.js`) against a
throwaway data directory, and cleans up after itself. Screenshots land in `tests/shots/`.

The test drives three independent Chrome clients with a fake camera/mic: it registers three
phone numbers, opens a private chat, sends text / a real voice note / a video, creates a group,
checks that a non-member is refused on read, post and media download, checks that no push is
sent to a non-member, then makes a real WebRTC audio call and measures audio bytes in both
directions. It does not prove anything about a physical phone.

## Layout

    server/index.js     HTTP + WebSocket server: auth, conversations, media, push, call signalling
    web/                the app (index.html, app.js, style.css, sw.js, manifest, Cairo font, icons)
    tests/e2e.js        the end-to-end proof
    brand/              app icon concepts + launcher-size proof
    data/               runtime data (JSON store + uploaded media) — synthetic test data only

## First admin on a host without a shell

On a PaaS you cannot run `tools/provision-admin.js`, so the server has a one-time bootstrap:
set `WISAAL_BOOTSTRAP_TOKEN` to a long random string, then `POST /api/bootstrap` once with
`{token, phone, displayName, password}`. It creates the first administrator only, refuses with 409
forever after one exists, and answers 404 when no token is configured. The token should be removed
from the environment once the account exists. `tests/bootstrap.js` covers all of that.

## Where the data lives

`server/store.js` puts all state behind one interface and picks a backend from the environment:

- default: `WISAAL_DATA` holds `db.json` and `media/` on disk (the Windows bundle, a VPS).
- `WISAAL_DB_URL=postgres://…`: the whole document lives in one row of `app_state`, media bytes in
  `media_blobs`, and nothing touches the local filesystem. This is the backend for a host whose disk
  is wiped on restart. `WISAAL_DB_NO_SSL=1` is for a local database.

The Postgres backend is written but has not been run against a real database yet, so treat it as
untested until it is.

## Giving it to someone to try

`docs/HOSTING-AR.md` is a one-page Arabic sheet for standing up a trial instance: provision the admin
locally, start the server with `WISAAL_INVITE_ONLY=1`, publish it over HTTPS, then invite one person.
The invite field is part of the registration form. HTTPS is not optional: the encryption layer needs
the browser's Web Crypto API, which browsers expose only in secure contexts.

## End-to-end encryption

Messages, voice notes, video, images and call signalling are encrypted on the device and decrypted on
the other device. The server stores sealed envelopes and ciphertext files, and hands out public keys
from `/api/keys`; it never has a private key, a message body or a media key. 1:1 chats use X3DH and
the Double Ratchet, groups use sender keys, calls use WebRTC's DTLS-SRTP plus sealed signalling and a
6-digit code both sides compare. Push notifications carry no content.

The full design, the reasoning, the deviations and the limits are in **docs/E2EE.md**. Read the
limits before claiming anything about privacy: metadata, group membership, key storage on the device
and the lack of an external audit are all still open. `WISAAL_REQUIRE_E2EE=0` exists only for
debugging and must never be used for real traffic.

## Phone and computer

The same app is one page. On a phone it is a single screen: the list, then the chat. At 900px wide
or more it becomes two panes, the conversation list on the right and the open chat on the left, with
a placeholder in the empty pane when nothing is open. Resizing the window switches between the two
without losing the open conversation, and the layout follows the window rather than the device.

## What is actually enforced

- Membership is checked on the server for every read, post, media download and push fan-out.
  Hiding a conversation in the UI is not the access control.
- Passwords are scrypt-hashed; session tokens are stored hashed; media is only served to members
  of a conversation the file was shared in.
- Calls are 1:1 only. Groups are messaging-only for now.
- End-to-end encrypted for content. The server refuses a message without an envelope when
  `WISAAL_REQUIRE_E2EE` is on (the default). It still sees metadata, and it decides group membership;
  docs/E2EE.md lists exactly what is and is not covered.

## TLS (app-scoped, no device trust changes)

    bash tools/make-certs.sh        # local CA + a server certificate for localhost and this LAN IP
    PORT=8443 node server/index.js  # serves https:// automatically when data/tls exists
    curl --cacert data/tls/ca.pem https://127.0.0.1:8443/api/health   # validates
    curl https://127.0.0.1:8443/api/health                            # fails: validation is on

The Android app trusts `data/tls/ca.pem` inside its own `network_security_config` (`res/raw/wisaal_ca.pem`).
Nothing is installed on the device and certificate validation is never relaxed. The full 30-check
suite also passes against https (`BASE=https://127.0.0.1:8443 node tests/e2e.js`); that browser run
uses a test-only flag to accept our own certificate, while validation itself is proven by the curl
checks above.

## Android builds (build-verified only, never run on a device)

    bash app/build.sh               # -> build/wisaal-app-0.1.apk   (com.wisaal.app: the app)
    bash android/build.sh           # -> build/wisaal-ring-test.apk (com.wisaal.ring: ring harness)

- `com.wisaal.app` is the private app: the chat UI in a WebView, TLS pinned to the app CA, no
  cleartext, mic/camera bridged to the page. Installable, but unverified on a real device.
- `com.wisaal.ring` is a separate internal harness that tests the ring path only (foreground
  service, full-screen intent, ringtone). It polls every three seconds; it is not the app's
  transport and must not be described as proof that a locked-screen ring works.
- There is no emulator here: no `/dev/kvm`, no `vmx`/`svm` CPU flags, 1 vCPU, ~1.7 GB RAM. Locked
  screen and background ringing can only be verified on a physical phone.

## Caller card (consent-based)

The owner writes optional Facebook / WhatsApp / email values in Settings and ticks exactly who may see
them. `GET /api/users/:id/card` returns `links: null` for anyone not on that list; the call offer and the
ring poll carry only the display name and the country-coded number, never the links. A locally saved
label (kept in the browser only) leads the incoming screen, with the owner's self-declared name shown
separately underneath. No reverse lookup, no enrichment, no address book upload.

## Invitation-only operation and deletion

    WISAAL_INVITE_ONLY=1 node server/index.js     # closed door; the first account bootstraps as admin
    node tests/crypto.js                          # 29 checks: X3DH, double ratchet, sender keys, media, call codes
    node tests/security.js                        # 29 checks: invites, limits, quota, relay credentials, authorization, deletion

The first account becomes admin and can issue single-use invite codes (Settings, or `POST /api/invites`).
Registration and login are rate limited per network, uploads per account. `POST /api/account/delete`
takes the password, then removes the account, its sessions, its messages, its unused media and its
conversations, including the other side's copy of a direct chat.

## Remote use and the pilot

`PILOT.md` covers what a cross-network pilot needs: a small VPS, a domain, Let's Encrypt, coturn for
relay, and FCM for push, with fetched prices and the decisions that need approval. The server reads
TURN settings from `WISAAL_TURN_URL`, `WISAAL_TURN_USER`, `WISAAL_TURN_PASS`.

## Known limits

- No Android build yet. The web app rings only while it is open; a push notification can arrive
  when it is closed, but a browser cannot raise a full-screen call UI on its own. Locked-screen
  ringing needs the native wrapper (foreground service + full-screen intent + ringtone).
- After an Android force-stop nothing can ring. That is true of WhatsApp too.
- Nothing has been tested on a physical phone or over a real network.
- Push delivery to a real phone screen is unverified: headless Chrome subscriptions are not backed
  by a live client, so the push service rejects them.
- For two phones on a LAN, the server needs a self-signed HTTPS certificate covering the LAN IP,
  because browsers refuse camera/microphone access on plain http origins other than localhost.
