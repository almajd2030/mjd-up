# End-to-end encryption in MJD Up

This document explains what is encrypted, how, why those choices were made, and what the
encryption does **not** cover. It is written to be read next to the code: `web/e2ee.js` is the
protocol, `web/e2ee-client.js` is the glue, and the server side lives in `server/index.js`
(`/api/keys`, `/api/keymsg`, the `send` handler and the call signalling handlers).

Status: implemented and tested in the browser and in Node. **Not audited.** Do not describe it as
"secure" without that qualifier.

---

## 1. What the encryption protects, and from whom

The threat we are designing against is the one a self-hosted chat server actually poses: the
server (and whoever runs it, or anyone who gets the machine or its backups) can read everything
it stores and can watch the traffic it relays. A phone on a hostile network is the second.

| Party | Messages | Voice notes / video | Calls | Metadata |
| --- | --- | --- | --- | --- |
| The MJD Up server and its database | ciphertext only | ciphertext only | never sees the media, only opaque signalling | sees who, when, how often, sizes, group membership |
| A TURN relay (future) | not applicable | not applicable | cannot decrypt: WebRTC media is DTLS-SRTP between the two phones | sees endpoints and volume |
| The push service (FCM/APNs) | no content | no content | no content | sees that a notification was sent, and the title the server chose |
| Someone who steals the phone | no: keys are on the device | no | no | no |

What this means in one sentence: the server stores and forwards sealed envelopes, and the keys
never leave the two devices.

---

## 2. The protocol, and why this one

| Piece | Choice | Why |
| --- | --- | --- |
| 1:1 handshake | **X3DH** (Extended Triple Diffie-Hellman), Signal's published design | Reviewed, widely deployed, and documented publicly. Asynchronous: the sender does not need the recipient online. |
| 1:1 message ratchet | **Double Ratchet** (DH ratchet + symmetric chain ratchets) | Gives forward secrecy (old keys are deleted, so a stolen state does not open old messages) and post-compromise recovery (a state stolen today stops working once the conversation ratchets past it). |
| Groups | **Sender Keys** (one sending chain per member per group, distributed over 1:1 sessions) | Signal's own group design before it moved to a newer scheme. It gives each member forward secrecy on their own sending chain and per-message signatures, without needing a group key agreement protocol. |
| AEAD | **XChaCha20-Poly1305** | 192-bit nonce, so a per-message key plus a zero nonce is safe; constant-time, no padding oracle, and available in libsodium. |
| Key derivation | **HKDF-SHA256** for the root/chain ratchets and X3DH, **HMAC-SHA256** for chain steps | Exactly what the Double Ratchet specification says. WebCrypto provides both. |
| Key agreement | **X25519**; identity signatures **Ed25519** | Both from libsodium, an audited library. |
| Media | **XChaCha20-Poly1305 secretstream** with a fresh key per file | Streaming AEAD: handles large files in chunks, authenticates every chunk, and the key is only ever inside the message envelope. |
| Calls | WebRTC **DTLS-SRTP** for the media, signalling inside the Double Ratchet, and a 6-digit code derived from both DTLS fingerprints | The media path is already end-to-end encrypted by WebRTC. The gap was the signalling: SDP and ICE carry the fingerprints, and a server that could rewrite them could insert itself. Sealing the signalling and comparing a short code closes that. |
| Verification | **Safety numbers** (12 groups of 5 digits from both identity keys) and a **call code** | The standard way to detect a server that swapped a key. |

### Why not libsignal (the reference implementation)?

The reference implementation is a Rust core with Node bindings. This app runs in a browser and in
an Android WebView, which would need its WebAssembly build; that build is not published as a
package we can install and verify. So the published protocol was implemented on top of audited
primitives instead of the audited implementation. That is the main honest caveat of this work:
**the design is reviewed, this implementation of it is not.** A production build should move to
the official library (its Rust core compiles for Android and can be called from the WebView host).

### Why not MLS (RFC 9420) for groups?

MLS is the correct long-term answer for groups: it gives forward secrecy and post-compromise
security across the whole group and, crucially, cryptographically enforced membership changes.
Implementing it from scratch is a research-grade job and would be a worse risk than sender keys
written carefully. The concrete gap that leaves is described in section 5.

### Small deviations from the Signal specification, stated plainly

- **Identity keys.** Signal signs and does Diffie-Hellman with one X25519 key using XEdDSA. This
  build keeps an Ed25519 identity key for signatures and derives an X25519 key from it with
  libsodium's conversion, so there is one published identity key and both operations work. The
  security property is the same; the construction is not byte-identical to libsignal.
- **Skipped message keys** are kept for up to 1000 messages per chain, then dropped.
- **No "sealed sender"**: the server sees who sent each envelope to which conversation.

---

## 3. How a conversation starts

1. On first sign-in the device creates an identity key (Ed25519), a signed prekey (X25519, signed
   by the identity key) and 20 one-time prekeys, and publishes the public halves to `/api/keys`.
   The server keeps public keys only. It replenishes below 5 remaining.
2. To send, the client fetches the recipient's bundle from `/api/keys/:id`. The server **hands out
   one one-time prekey and deletes it**, so a prekey is used once.
3. The client verifies the signed prekey's signature against the identity key, runs X3DH
   (3 DH operations when no one-time prekey is left, 4 with one), and derives the shared secret.
4. The first message carries the prekey material in its envelope. The recipient rebuilds the same
   secret from its own private keys, then both sides ratchet from there.
5. The recipient records the sender's identity key. If a later prekey message arrives for the same
   contact with a **different** identity key, decryption refuses and the user is told the identity
   changed; the app never silently accepts it.

## 4. Message formats (what the server stores)

```jsonc
// 1:1 message, first one on a session
{ "v":1, "t":"p2p", "dh":"…", "pn":0, "n":0, "ct":"…",
  "prekey": { "ik":"…", "ek":"…", "spkId":1, "opkId":7 } }

// 1:1 message after the session exists
{ "v":1, "t":"p2p", "dh":"…", "pn":3, "n":11, "ct":"…" }

// group message, signed by the sender's identity key
{ "v":1, "t":"sk", "conv":"c_…", "keyId":"sk_…", "n":4, "ct":"…", "sig":"…", "sigPub":"…" }
```

The plaintext inside is `{"body":"…"}` for text and
`{"body":"", "media":{"id":"m_…","key":"…","header":"…","mime":"audio/webm"}}` for a voice note,
video or image. The media key therefore travels only inside the sealed envelope; the file itself is
stored as ciphertext and is useless without it.

Group sender keys are distributed as a control message (`{"v":1,"t":"skdm",…}`) sealed to each
member over their 1:1 session, delivered through `/api/keymsg` so an offline member still gets it,
and never rendered as a chat message.

---

## 5. What the encryption does **not** cover

Be explicit about these when talking about the product.

1. **Metadata.** The server still sees who talks to whom, when, how often, message sizes, message
   kinds (text/voice/video), conversation membership, who is online, and every phone number. Hiding
   that needs sealed sender, padding and a different architecture.
2. **Group membership is server-asserted.** The server decides who is in a group. It cannot read
   messages, but a malicious server could add an account to a group; a member's client would then
   hand that account a sender key, and it would read future messages. Nothing in the cryptography
   stops that today. MLS would. Until then, treat group membership as trusted from the server.
3. **Push notifications.** Content-free, but the push service learns that a message arrived, its
   timing, and the title the server chose (a contact name for 1:1, a group name for groups).
4. **Key storage on the device.** In this prototype the private keys live in browser local storage.
   Any script that runs in the app's origin (an XSS bug) can read them. A shipping Android build
   must keep them in the Android Keystore, non-exportable.
5. **One device per account.** There is no multi-device sync and no way to add a second device to
   an existing session. Logging out and back in on the same browser keeps the identity; a new
   browser is a new identity, and contacts see an identity change.
6. **No key transparency.** Identity keys are trust-on-first-use plus the safety number. A server
   that swaps a bundle **before** the first message can read that conversation until the two people
   compare safety numbers. This is the same trade-off WhatsApp and Signal make at the "compare
   numbers" level.
7. **Compromised device or OS.** Nothing here helps if the phone itself is compromised.
8. **Backups and retention.** No backup exists in this build, so nothing to encrypt there; there is
   also no written retention period yet.
9. **Availability.** A server can always refuse service, drop messages or replay them (replays are
   rejected by the ratchet, drops are not detectable).
10. **Audit.** No third party has reviewed this code.

---

## 6. Calls, specifically

WebRTC already encrypts the media end to end with DTLS-SRTP; the browser does that for us. What
was missing was the signalling: SDP and ICE candidates carry the DTLS fingerprints, and they used
to travel as plaintext through the server, which meant a malicious server could rewrite a
fingerprint and sit in the middle.

Now:

- `call-offer`, `call-answer` and `ice` payloads are sealed with the 1:1 ratchet, so the server
  forwards opaque envelopes and cannot alter them without the receiver noticing.
- Both phones read the two DTLS fingerprints out of the (now authenticated) SDP, hash them in a
  fixed order and show the same 6-digit **call code**. If the two phones show the same code, the
  media is going straight between them.

What a call still reveals: that a call happened, who called whom, when, and how long, plus the
media volume. A future TURN relay sees endpoints and volume but cannot decrypt the media.

---

## 7. Tests, and what each one proves

`node tests/crypto.js` — 29 protocol checks, run against the same `web/e2ee.js` the app loads:

- bundle shape, signed-prekey verification, and refusal of a swapped signed prekey
- X3DH agreement in both directions, prekey message fields, replies on the same session
- 40 messages alternating direction (forces DH ratchet steps), all decrypting
- out-of-order delivery, with bounded skipped-key handling
- modified ciphertext and edited counters rejected
- a message that was already read cannot be replayed into the same state
- a saved copy of an old state cannot read messages after the conversation ratcheted past it
- a different identity claiming the same contact is refused
- safety number: identical on both sides, changes when a key changes
- media: encrypt/decrypt byte for byte, tampered bytes rejected, wrong key rejected
- groups: every member decrypts, out-of-order works, forged signature rejected, a member who never
  got the sender key cannot read, and a sender key is bound to its group
- call fingerprints and the 6-digit code

`node tests/e2e.js` — 45 browser checks, including: messages and media actually arrive decrypted on
the other side, and the server's own database contains no message plaintext while every media file
on disk is ciphertext rather than a playable original.

`node tests/security.js` — 29 checks, including: a plaintext message is refused by the server, and
account deletion still keeps the other person's messages.

What these tests cannot show: anything about a real Android device, a real lock screen, two real
networks, or a real second person. Those are listed in section 8.

---

## 8. What still needs a real device, or a second person

- The Android app keeping keys in the Keystore instead of local storage.
- Behaviour when the app is killed or the phone is locked: the envelope waits on the server, and
  decryption happens when the app next runs. Ringing on a locked screen is still unproven.
- Two phones on two real networks, which needs a deployed TURN relay.
- A safety-number comparison between two real people (the flow exists; the human step does not).

## 9. Decisions this work needs from the owner

1. **Accept the unaudited implementation for the pilot, or wait for a reviewed one?** The design is
   Signal's; the code is ours. A pilot between people who know each other, with safety numbers
   compared out loud, is a reasonable risk. Anything public is not.
2. **Multi-device.** Staying single-device keeps the design simple. Adding a second device needs a
   proper session-management design.
3. **Group membership trust.** Accept "the server decides who is in the group" for the pilot, or
   budget for MLS later.
