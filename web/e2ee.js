/* MJD Up end-to-end encryption.

   Design (see docs/E2EE.md for the reasoning and the limits):
   - 1:1 chats and call signalling: X3DH handshake + Double Ratchet, Signal's published design.
   - Groups: Sender Keys, Signal's published group design (one chain per sender per group).
   - Content encryption: XChaCha20-Poly1305 with a single-use message key.
   - Key agreement: X25519 (libsodium). Identity signatures: Ed25519 (libsodium).
   - Key derivation: HKDF-SHA256 and HMAC-SHA256 (WebCrypto).

   The protocol is Signal's; this implementation of it is ours and has not been audited.
   Private keys live in the browser's local storage in this prototype; a shipping build must
   keep them in the Android Keystore / iOS Keychain instead. */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MJDUpE2EE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const V = 1;
  const INFO_X3DH = 'MJDUp_X3DH_v1';
  const INFO_RK = 'MJDUp_RK_v1';
  const INFO_SK = 'MJDUp_SK_v1';
  const MAX_SKIP = 1000;

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  let sodiumRef = null;
  async function init(sodium) {
    sodiumRef = sodium || globalThis.sodium;
    if (!sodiumRef) throw new Error('sodium is not loaded');
    await sodiumRef.ready;
    return true;
  }
  function sod() {
    if (!sodiumRef) throw new Error('e2ee: call init() first');
    return sodiumRef;
  }
  const subtle = () => globalThis.crypto.subtle;

  /* ---------------- encoding ---------------- */
  const B64 = () => sod().base64_variants.URLSAFE_NO_PADDING;
  const b64 = (u8) => sod().to_base64(u8, B64());
  const unb64 = (s) => sod().from_base64(String(s), B64());
  const rnd = (n) => sod().randombytes_buf(n);
  const eq = (a, b) => a.length === b.length && sod().memcmp(a, b) === 0;

  /* ---------------- KDFs ---------------- */
  async function hkdf(ikm, salt, label, len) {
    const key = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    const bits = await subtle().deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: salt || new Uint8Array(32), info: enc.encode(label) },
      key, len * 8,
    );
    return new Uint8Array(bits);
  }
  async function hmac(key, data) {
    const k = await subtle().importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await subtle().sign('HMAC', k, data));
  }
  // root key ratchet: KDF_RK(rk, dh) -> (new root, new chain)
  async function kdfRk(rk, dhOut) {
    const out = await hkdf(dhOut, rk, INFO_RK, 64);
    return { root: out.slice(0, 32), chain: out.slice(32) };
  }
  // chain key ratchet: KDF_CK(ck) -> (message key, next chain key)
  async function kdfCk(ck) {
    const mk = await hmac(ck, new Uint8Array([1]));
    const next = await hmac(ck, new Uint8Array([2]));
    return { mk: mk.slice(0, 32), next };
  }

  /* ---------------- primitives ---------------- */
  const ZERO_NONCE = new Uint8Array(24);
  function aeadSeal(key, plaintext, ad) {
    return sod().crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, ad || null, null, ZERO_NONCE, key);
  }
  function aeadOpen(key, ciphertext, ad) {
    try {
      return sod().crypto_aead_xchacha20poly1305_ietf_decrypt(null, ciphertext, ad || null, ZERO_NONCE, key);
    } catch (e) {
      return null;
    }
  }
  function dh(priv, pub) { return sod().crypto_scalarmult(priv, pub); }
  function dhPair() { const k = sod().crypto_kx_keypair(); return { pub: k.publicKey, priv: k.privateKey }; }
  const ikToX = (pub) => sod().crypto_sign_ed25519_pk_to_curve25519(pub);
  const ikSkToX = (priv) => sod().crypto_sign_ed25519_sk_to_curve25519(priv);

  /* ---------------- identity ---------------- */
  function createIdentity(opkCount) {
    const s = sod();
    const ik = s.crypto_sign_keypair();
    const spk = dhPair();
    const sig = s.crypto_sign_detached(spk.pub, ik.privateKey);
    const n = opkCount == null ? 20 : opkCount;
    const opks = [];
    for (let i = 0; i < n; i++) { const k = dhPair(); opks.push({ id: i + 1, pub: k.pub, priv: k.priv }); }
    return {
      v: V, ikPub: b64(ik.publicKey), ikPriv: b64(ik.privateKey),
      spk: { id: 1, pub: b64(spk.pub), priv: b64(spk.priv), sig: b64(sig) },
      opks: opks.map((o) => ({ id: o.id, pub: b64(o.pub), priv: b64(o.priv) })),
      nextOpkId: n + 1,
    };
  }

  function newOneTimePreKeys(identity, count) {
    const made = [];
    for (let i = 0; i < (count || 20); i++) {
      const k = dhPair();
      const id = identity.nextOpkId++;
      identity.opks.push({ id, pub: b64(k.pub), priv: b64(k.priv) });
      made.push({ id, pub: b64(k.pub) });
    }
    return made;
  }

  // what the server stores and hands to anyone who wants to message this account
  function publicBundle(identity) {
    return {
      v: V,
      identityKey: identity.ikPub,
      signedPreKey: { id: identity.spk.id, publicKey: identity.spk.pub, signature: identity.spk.sig },
      oneTimePreKeys: identity.opks.map((o) => ({ id: o.id, publicKey: o.pub })),
    };
  }

  function verifySignedPreKey(bundle) {
    const s = sod();
    if (!bundle || !bundle.identityKey || !bundle.signedPreKey) return false;
    try {
      return s.crypto_sign_verify_detached(unb64(bundle.signedPreKey.signature), unb64(bundle.signedPreKey.publicKey), unb64(bundle.identityKey));
    } catch (e) { return false; }
  }

  /* ---------------- X3DH ---------------- */
  async function x3dhSend(identity, bundle, opkPublic) {
    // 3-DH when the peer has no one-time prekey left, 4-DH otherwise
    const s = sod();
    const ek = dhPair();
    const ikPrivX = ikSkToX(unb64(identity.ikPriv));
    const ikBPubX = ikToX(unb64(bundle.identityKey));
    const spkB = unb64(bundle.signedPreKey.publicKey);
    const parts = [dh(ikPrivX, spkB), dh(ek.priv, ikBPubX), dh(ek.priv, spkB)];
    if (opkPublic) parts.push(dh(ek.priv, opkPublic));
    const ikm = concat([new Uint8Array(32).fill(0xff), ...parts]);
    const sk = await hkdf(ikm, new Uint8Array(32), INFO_X3DH, 32);
    return { sk, ek, spkB };
  }

  async function x3dhReceive(identity, msg) {
    const ikAPub = unb64(msg.ik);
    const ekA = unb64(msg.ek);
    const spk = identity.spk && identity.spk.id === msg.spkId ? identity.spk : null;
    if (!spk) throw new Error('المفتاح المؤقت للمحادثة مش موجود على الجهاز ده');
    const spkPriv = unb64(spk.priv);
    const opk = msg.opkId ? identity.opks.find((o) => o.id === msg.opkId) : null;
    if (msg.opkId && !opk) throw new Error('مفتاح التأسيس اتستخدم خلاص');
    const ikPrivX = ikSkToX(unb64(identity.ikPriv));
    const ikAX = ikToX(ikAPub);
    const parts = [dh(spkPriv, ikAX), dh(ikPrivX, ekA), dh(spkPriv, ekA)];
    if (opk) parts.push(dh(unb64(opk.priv), ekA));
    const ikm = concat([new Uint8Array(32).fill(0xff), ...parts]);
    const sk = await hkdf(ikm, new Uint8Array(32), INFO_X3DH, 32);
    return { sk, spkPair: { pub: spk.pub, priv: spk.priv } };
  }

  function concat(list) {
    let len = 0;
    for (const a of list) len += a.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const a of list) { out.set(a, o); o += a.length; }
    return out;
  }

  /* ---------------- Double Ratchet ---------------- */
  async function ratchetInitSender(sk, peerSpkPub) {
    const dhs = dhPair();
    const rk = await kdfRk(sk, dh(dhs.priv, peerSpkPub));
    return {
      v: V, root: b64(rk.root), dhs: { pub: b64(dhs.pub), priv: b64(dhs.priv) }, dhr: b64(peerSpkPub),
      cks: b64(rk.chain), ckr: null, ns: 0, nr: 0, pn: 0, skipped: {},
    };
  }
  function ratchetInitReceiver(sk, spkPair) {
    return {
      v: V, root: b64(sk), dhs: { pub: spkPair.pub, priv: spkPair.priv }, dhr: null,
      cks: null, ckr: null, ns: 0, nr: 0, pn: 0, skipped: {},
    };
  }

  function headerBytes(h) {
    return enc.encode([h.dh, h.pn, h.n].join('|'));
  }

  async function ratchetEncrypt(st, plaintext) {
    if (!st.cks) throw new Error('مفيش سلسلة إرسال جاهزة');
    const ck = unb64(st.cks);
    const step = await kdfCk(ck);
    st.cks = b64(step.next);
    const h = { dh: st.dhs.pub, pn: st.pn, n: st.ns };
    st.ns++;
    const ct = aeadSeal(step.mk, enc.encode(plaintext), headerBytes(h));
    return { dh: h.dh, pn: h.pn, n: h.n, ct: b64(ct) };
  }

  async function skipMessageKeys(st, until) {
    if (st.ckr == null) return;
    if (until - st.nr > MAX_SKIP) throw new Error('فجوة رسايل كبيرة أوي');
    let ck = unb64(st.ckr);
    while (st.nr < until) {
      const step = await kdfCk(ck);
      st.skipped[st.dhr + ':' + st.nr] = b64(step.mk);
      ck = step.next;
      st.nr++;
    }
    st.ckr = b64(ck);
    const keys = Object.keys(st.skipped);
    if (keys.length > MAX_SKIP) for (const k of keys.slice(0, keys.length - MAX_SKIP)) delete st.skipped[k];
  }

  async function dhRatchet(st, headerDh) {
    st.pn = st.ns;
    st.ns = 0;
    st.nr = 0;
    st.dhr = headerDh;
    const recv = await kdfRk(unb64(st.root), dh(unb64(st.dhs.priv), unb64(st.dhr)));
    st.root = b64(recv.root);
    st.ckr = b64(recv.chain);
    const fresh = dhPair();
    st.dhs = { pub: b64(fresh.pub), priv: b64(fresh.priv) };
    const send = await kdfRk(unb64(st.root), dh(fresh.priv, unb64(st.dhr)));
    st.root = b64(send.root);
    st.cks = b64(send.chain);
  }

  async function ratchetDecrypt(st, header) {
    const skippedKey = st.skipped[header.dh + ':' + header.n];
    if (skippedKey) {
      const pt = aeadOpen(unb64(skippedKey), unb64(header.ct), headerBytes(header));
      if (!pt) return null;
      delete st.skipped[header.dh + ':' + header.n];
      return dec.decode(pt);
    }
    if (st.dhr !== header.dh) {
      await skipMessageKeys(st, header.pn);
      await dhRatchet(st, header.dh);
    }
    await skipMessageKeys(st, header.n);
    if (!st.ckr) return null;
    const step = await kdfCk(unb64(st.ckr));
    st.ckr = b64(step.next);
    st.nr++;
    const pt = aeadOpen(step.mk, unb64(header.ct), headerBytes(header));
    return pt ? dec.decode(pt) : null;
  }

  /* ---------------- session manager ---------------- */
  function makeStore(backing) {
    // backing: { getItem, setItem, removeItem } — localStorage in the browser, a Map in tests
    const get = (k) => { try { const v = backing.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } };
    const set = (k, v) => backing.setItem(k, JSON.stringify(v));
    const del = (k) => backing.removeItem(k);
    return { get, set, del };
  }

  const identityKey = (userId) => 'e2ee.identity.' + userId;
  const sessionKey = (userId, peerId) => 'e2ee.session.' + userId + '.' + peerId;
  const peerKeyKey = (userId, peerId) => 'e2ee.peer.' + userId + '.' + peerId;

  async function loadOrCreateIdentity(store, userId) {
    let id = store.get(identityKey(userId));
    if (!id) {
      id = createIdentity(20);
      store.set(identityKey(userId), id);
    }
    return id;
  }

  function peerIdentity(store, userId, peerId) {
    return store.get(peerKeyKey(userId, peerId));
  }
  function rememberPeerIdentity(store, userId, peerId, identityKeyB64) {
    const prev = peerIdentity(store, userId, peerId);
    store.set(peerKeyKey(userId, peerId), identityKeyB64);
    return prev && prev !== identityKeyB64 ? 'changed' : (prev ? 'same' : 'new');
  }

  async function sessionFor(store, userId, peerId, identity, bundle, opkPublicB64, opkId) {
    const existing = store.get(sessionKey(userId, peerId));
    if (existing) return { session: existing, fresh: false };
    if (!bundle) throw new Error('مفتاح الطرف التاني مش متاح');
    if (!verifySignedPreKey(bundle)) throw new Error('توقيع مفتاح الطرف التاني مش سليم');
    const x = await x3dhSend(identity, bundle, opkPublicB64 ? unb64(opkPublicB64) : null);
    const session = await ratchetInitSender(x.sk, x.spkB);
    const prekey = {
      ik: identity.ikPub, ek: b64(x.ek.pub), spkId: bundle.signedPreKey.id,
      opkId: opkPublicB64 ? (opkId || null) : null,
    };
    store.set(sessionKey(userId, peerId), session);
    return { session, fresh: true, prekey };
  }

  async function encryptForPeer(opts) {
    const { store, userId, peerId, identity, bundle, opkPublicB64, opkId, plaintext } = opts;
    let { session, fresh, prekey } = await sessionFor(store, userId, peerId, identity, bundle, opkPublicB64, opkId);
    const header = await ratchetEncrypt(session, plaintext);
    store.set(sessionKey(userId, peerId), session);
    const env = { v: V, t: 'p2p', dh: header.dh, pn: header.pn, n: header.n, ct: header.ct };
    if (fresh && prekey) Object.assign(env, { prekey: { ik: prekey.ik, ek: prekey.ek, spkId: prekey.spkId, opkId: prekey.opkId } });
    return env;
  }

  async function decryptFromPeer(opts) {
    const { store, userId, peerId, identity, envelope } = opts;
    const env = typeof envelope === 'string' ? JSON.parse(envelope) : envelope;
    if (!env || env.t !== 'p2p') throw new Error('ظرف مش معروف');
    let session = store.get(sessionKey(userId, peerId));
    if (env.prekey) {
      const known = peerIdentity(store, userId, peerId);
      if (known && known !== env.prekey.ik) throw new Error('هوية الطرف التاني اتغيرت. وقف واتأكد.');
      rememberPeerIdentity(store, userId, peerId, env.prekey.ik);
      if (!session) {
        const x = await x3dhReceive(identity, env.prekey);
        session = ratchetInitReceiver(x.sk, x.spkPair);
      }
    }
    if (!session) throw new Error('مفيش جلسة مشفرة مع الطرف ده');
    const text = await ratchetDecrypt(session, env);
    if (text == null) throw new Error('الرسالة مش سليمة أو اتعدلت');
    store.set(sessionKey(userId, peerId), session);
    return text;
  }

  /* ---------------- sender keys (groups) ---------------- */
  function senderKeyId(convId) { return 'sk_' + convId.slice(-6) + '_' + Math.random().toString(36).slice(2, 8); }

  function createSenderKey() {
    const s = sod();
    return { keyId: senderKeyId('x'), chain: b64(rnd(32)), n: 0, sigPub: null, sigPriv: null, sig: s.crypto_sign_keypair() };
  }

  async function senderKeyFor(store, userId, convId) {
    const k = 'e2ee.sk.' + userId + '.' + convId;
    let sk = store.get(k);
    if (!sk) {
      const made = createSenderKey();
      sk = { keyId: made.keyId, chain: made.chain, n: 0, sigPub: b64(made.sig.publicKey), sigPriv: b64(made.sig.privateKey) };
      store.set(k, sk);
    }
    return sk;
  }

  // what each member receives over their 1:1 session so they can read this sender's group messages
  async function senderKeyDistribution(store, userId, convId) {
    const sk = await senderKeyFor(store, userId, convId);
    return JSON.stringify({ v: V, t: 'skdm', conv: convId, keyId: sk.keyId, chain: sk.chain, n: sk.n, sigPub: sk.sigPub });
  }

  async function applySenderKey(store, userId, convId, fromUserId, skdmJson) {
    const d = typeof skdmJson === 'string' ? JSON.parse(skdmJson) : skdmJson;
    if (!d || d.t !== 'skdm' || d.conv !== convId) throw new Error('توزيع مفتاح المجموعة مش سليم');
    store.set('e2ee.recvsk.' + userId + '.' + convId + '.' + fromUserId, { keyId: d.keyId, chain: d.chain, n: d.n || 0, sigPub: d.sigPub });
    return d.keyId;
  }

  async function encryptGroup(opts) {
    const { store, userId, convId, plaintext } = opts;
    const sk = await senderKeyFor(store, userId, convId);
    const step = await kdfCk(unb64(sk.chain));
    const n = sk.n;
    sk.chain = b64(step.next);
    sk.n = n + 1;
    store.set('e2ee.sk.' + userId + '.' + convId, sk);
    const ad = enc.encode(convId + '|' + sk.keyId + '|' + n);
    const ct = aeadSeal(step.mk, enc.encode(plaintext), ad);
    const sig = sod().crypto_sign_detached(concat([ad, ct]), unb64(sk.sigPriv));
    return { v: V, t: 'sk', conv: convId, keyId: sk.keyId, n, ct: b64(ct), sig: b64(sig), sigPub: sk.sigPub };
  }

  async function decryptGroup(opts) {
    const { store, userId, convId, fromUserId, envelope } = opts;
    const env = typeof envelope === 'string' ? JSON.parse(envelope) : envelope;
    if (!env || env.t !== 'sk' || env.conv !== convId) throw new Error('ظرف مجموعة مش معروف');
    const rk = store.get('e2ee.recvsk.' + userId + '.' + convId + '.' + fromUserId);
    if (!rk) throw new Error('مفتاح المرسل مش موجود عندك');
    if (rk.keyId !== env.keyId) throw new Error('مفتاح المرسل اتغير. محتاج توزيع جديد.');
    const ad = enc.encode(convId + '|' + env.keyId + '|' + env.n);
    const ct = unb64(env.ct);
    const sigPub = unb64(env.sigPub || rk.sigPub);
    const ok = sod().crypto_sign_verify_detached(unb64(env.sig), concat([ad, ct]), sigPub);
    if (!ok) throw new Error('توقيع رسالة المجموعة مش سليم');
    rk.skipped = rk.skipped || {};
    if (env.n < rk.n) {
      const held = rk.skipped[env.n];
      if (!held) throw new Error('رسالة مجموعة اتكررت');
      const old = aeadOpen(unb64(held), ct, ad);
      if (!old) throw new Error('رسالة المجموعة مش سليمة');
      delete rk.skipped[env.n];
      store.set('e2ee.recvsk.' + userId + '.' + convId + '.' + fromUserId, rk);
      return dec.decode(old);
    }
    let chain = unb64(rk.chain);
    let n = rk.n;
    if (env.n - n > MAX_SKIP) throw new Error('فجوة رسايل كبيرة أوي');
    while (n < env.n) {
      const step = await kdfCk(chain);
      rk.skipped[n] = b64(step.mk);
      chain = step.next;
      n++;
    }
    const step = await kdfCk(chain);
    const pt = aeadOpen(step.mk, ct, ad);
    if (!pt) throw new Error('رسالة المجموعة مش سليمة');
    rk.chain = b64(step.next);
    rk.n = n + 1;
    const held = Object.keys(rk.skipped);
    if (held.length > MAX_SKIP) for (const k of held.slice(0, held.length - MAX_SKIP)) delete rk.skipped[k];
    store.set('e2ee.recvsk.' + userId + '.' + convId + '.' + fromUserId, rk);
    return dec.decode(pt);
  }

  /* ---------------- media ---------------- */
  function encryptBytes(bytes) {
    const s = sod();
    const key = s.crypto_secretstream_xchacha20poly1305_keygen();
    const push = s.crypto_secretstream_xchacha20poly1305_init_push(key);
    const chunks = [];
    const CH = 64 * 1024;
    if (bytes.length === 0) {
      chunks.push(s.crypto_secretstream_xchacha20poly1305_push(push.state, bytes, null, s.crypto_secretstream_xchacha20poly1305_TAG_FINAL));
    } else {
      for (let off = 0; off < bytes.length; off += CH) {
        const part = bytes.subarray(off, Math.min(off + CH, bytes.length));
        const tag = off + CH >= bytes.length ? s.crypto_secretstream_xchacha20poly1305_TAG_FINAL : 0;
        chunks.push(s.crypto_secretstream_xchacha20poly1305_push(push.state, part, null, tag));
      }
    }
    return { key: b64(key), header: b64(push.header), data: concat(chunks) };
  }

  function decryptBytes(keyB64, headerB64, data) {
    const s = sod();
    const pull = s.crypto_secretstream_xchacha20poly1305_init_pull(unb64(headerB64), unb64(keyB64));
    const out = [];
    const CH = 64 * 1024 + s.crypto_secretstream_xchacha20poly1305_ABYTES;
    for (let off = 0; off < data.length; off += CH) {
      const res = s.crypto_secretstream_xchacha20poly1305_pull(pull.state || pull, data.subarray(off, Math.min(off + CH, data.length)), null);
      if (!res) throw new Error('الملف المشفر مش سليم');
      out.push(res.message);
    }
    return concat(out);
  }

  /* ---------------- verification strings ---------------- */
  // Signal-style safety number: both identity keys, sorted, hashed, shown as 12 groups of 5 digits
  function safetyNumber(ikA, ikB) {
    const s = sod();
    const a = unb64(ikA);
    const b = unb64(ikB);
    const ordered = String(ikA) <= String(ikB) ? [a, b] : [b, a];
    const h = s.crypto_generichash(60, concat(ordered), null);
    let digits = '';
    for (const byte of h) digits += String(byte % 10);
    const groups = [];
    for (let i = 0; i < 12; i++) groups.push(digits.slice(i * 5, i * 5 + 5));
    return groups.join(' ');
  }

  // short code both sides can read out loud to confirm the call is between the two real phones
  function callCode(fpA, fpB) {
    const s = sod();
    const a = enc.encode(String(fpA));
    const b = enc.encode(String(fpB));
    const ordered = String(fpA) <= String(fpB) ? [a, b] : [b, a];
    const h = s.crypto_generichash(8, concat(ordered), null);
    const num = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0;
    return String(num % 1000000).padStart(6, '0');
  }

  function fingerprintFromSdp(sdp) {
    const m = /a=fingerprint:([a-z0-9-]+)\s+([0-9A-Fa-f:]+)/i.exec(String(sdp || ''));
    return m ? m[1].toLowerCase() + ' ' + m[2].toUpperCase() : null;
  }

  return {
    V, init, createIdentity, newOneTimePreKeys, publicBundle, verifySignedPreKey,
    makeStore, loadOrCreateIdentity, peerIdentity, rememberPeerIdentity,
    encryptForPeer, decryptFromPeer,
    senderKeyDistribution, applySenderKey, encryptGroup, decryptGroup,
    encryptBytes, decryptBytes,
    safetyNumber, callCode, fingerprintFromSdp,
    // exposed for tests
    _internal: { hkdf, hmac, kdfRk, kdfCk, ratchetInitSender, ratchetInitReceiver, ratchetEncrypt, ratchetDecrypt, x3dhSend, x3dhReceive, b64, unb64, concat },
  };
});
