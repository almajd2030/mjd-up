/* MJD Up: glue between the app and the end-to-end encryption layer (web/e2ee.js).

   Responsibilities:
   - keep this device's identity keys and publish the public half to the server
   - encrypt/decrypt chat messages, group sender keys, media keys and call signalling
   - decrypt media bytes into a blob URL the UI can play
   The server only ever sees public keys, ciphertext envelopes and ciphertext media. */
(function (root) {
  'use strict';
  const E = () => root.MJDUpE2EE;

  const S = {
    ready: false,
    store: null,
    identity: null,
    userId: null,
    api: null,
    token: null,
    bundles: {},          // peerId -> { bundle, fetchedAt }
    sentKeys: {},         // convId -> { memberId: keyId }
    mediaCache: new Map(), // mediaId -> blob url
    lastError: null,
  };

  function lsBacking() {
    return {
      getItem: (k) => root.localStorage.getItem(k),
      setItem: (k, v) => root.localStorage.setItem(k, v),
      removeItem: (k) => root.localStorage.removeItem(k),
    };
  }

  async function boot(opts) {
    const api = opts.api;
    S.api = api;
    S.token = opts.token || null;
    S.userId = opts.userId;
    await E().init(root.sodium);
    S.store = E().makeStore(lsBacking());
    S.identity = await E().loadOrCreateIdentity(S.store, S.userId);
    S.ready = true;
    await publishKeys();
    await collectKeyMessages();
    return { identity: S.identity.ikPub, opks: S.identity.opks.length };
  }

  async function publishKeys() {
    const bundle = E().publicBundle(S.identity);
    const mine = await S.api('/api/keys/me').catch(() => null);
    // The server may already hold keys for this account from another device or an older install.
    // If they are not this device's identity, this device could never read anything addressed to the
    // account, so publish our own bundle instead of silently staying broken.
    let publishedSame = false;
    if (mine && mine.registered) {
      const own = await S.api('/api/keys/' + encodeURIComponent(S.userId)).catch(() => null);
      publishedSame = !!(own && own.identityKey === bundle.identityKey);
    }
    if (mine && mine.registered && publishedSame && mine.oneTimePreKeys >= 5) return { skipped: true };
    if (mine && mine.registered && publishedSame) {
      const made = E().newOneTimePreKeys(S.identity, 20);
      await S.api('/api/keys/opk', { method: 'POST', body: { oneTimePreKeys: made } });
      return { replenished: made.length };
    }
    await S.api('/api/keys', { method: 'POST', body: bundle });
    return { registered: true, replacedOtherDevice: !!(mine && mine.registered), opks: bundle.oneTimePreKeys.length };
  }

  async function bundleFor(peerId, refresh) {
    const held = S.bundles[peerId];
    if (held && !refresh && Date.now() - held.fetchedAt < 5 * 60 * 1000) return held.bundle;
    const b = await S.api('/api/keys/' + encodeURIComponent(peerId));
    S.bundles[peerId] = { bundle: b, fetchedAt: Date.now() };
    return b;
  }

  async function encryptFor(peerId, plaintext) {
    const b = await bundleFor(peerId);
    const opk = b.oneTimePreKey;
    const env = await E().encryptForPeer({
      store: S.store, userId: S.userId, peerId, identity: S.identity,
      bundle: b, opkPublicB64: opk ? opk.publicKey : null, opkId: opk ? opk.id : null,
      plaintext,
    });
    // a one-time prekey is spent, so the next message must ask for a fresh bundle
    if (opk) delete S.bundles[peerId];
    return env;
  }

  async function decryptFrom(peerId, envelope) {
    return E().decryptFromPeer({ store: S.store, userId: S.userId, peerId, identity: S.identity, envelope });
  }

  function peerIdentityKey(peerId) {
    return E().peerIdentity(S.store, S.userId, peerId);
  }

  /* ---------- group sender keys ---------- */
  async function ensureGroupKeys(conversation, sendKeyMessage) {
    if (!conversation || conversation.type !== 'group') return 0;
    const convId = conversation.id;
    const skdm = await E().senderKeyDistribution(S.store, S.userId, convId);
    const keyId = JSON.parse(skdm).keyId;
    S.sentKeys[convId] = S.sentKeys[convId] || {};
    let sent = 0;
    for (const m of conversation.memberIds) {
      if (m === S.userId) continue;
      if (S.sentKeys[convId][m] === keyId) continue;
      const env = await encryptFor(m, skdm);
      await sendKeyMessage(m, env);
      S.sentKeys[convId][m] = keyId;
      sent++;
    }
    return sent;
  }

  async function applyKeyMessage(fromUserId, envelope) {
    const text = await decryptFrom(fromUserId, envelope);
    const d = JSON.parse(text);
    if (!d || d.t !== 'skdm') throw new Error('توزيع مفتاح غير معروف');
    const existing = S.store.get('e2ee.recvsk.' + S.userId + '.' + d.conv + '.' + fromUserId);
    if (existing && existing.keyId === d.keyId) return { conv: d.conv, from: fromUserId, duplicate: true };
    await E().applySenderKey(S.store, S.userId, d.conv, fromUserId, d);
    return { conv: d.conv, from: fromUserId };
  }

  /* ---------- messages ---------- */
  async function encryptMessage(conversation, payload) {
    const text = JSON.stringify(payload);
    if (conversation.type === 'group') {
      const env = await E().encryptGroup({ store: S.store, userId: S.userId, convId: conversation.id, plaintext: text });
      return env;
    }
    const peer = conversation.members.find((u) => u.id !== S.userId);
    if (!peer) throw new Error('المحادثة من غير طرف تاني');
    return encryptFor(peer.id, text);
  }

  async function decryptMessage(msg, conversation) {
    if (!msg.enc) throw new Error('رسالة من غير تشفير');
    const env = msg.enc;
    if (env.t === 'sk') {
      const text = await E().decryptGroup({ store: S.store, userId: S.userId, convId: conversation.id, fromUserId: msg.from, envelope: env });
      return JSON.parse(text);
    }
    const text = await decryptFrom(msg.from, env);
    return JSON.parse(text);
  }

  async function decryptHistory(messages, conversation) {
    for (const m of messages) {
      if (!m.enc) continue;
      try {
        m.plain = await decryptMessage(m, conversation);
        m.decryptError = null;
      } catch (e) {
        m.plain = null;
        m.decryptError = e.message || 'مش قادر أفك التشفير';
      }
    }
    return messages;
  }

  /* ---------- media ---------- */
  async function mediaBlobUrl(mediaId, keyB64, headerB64, mime) {
    const cacheKey = mediaId + '|' + (keyB64 || '').slice(0, 8);
    if (S.mediaCache.has(cacheKey)) return S.mediaCache.get(cacheKey);
    const res = await fetch('/api/media/' + mediaId + '?token=' + encodeURIComponent(S.token || ''));
    if (!res.ok) throw new Error('الملف مش متاح');
    const bytes = new Uint8Array(await res.arrayBuffer());
    const plain = keyB64 ? E().decryptBytes(keyB64, headerB64, bytes) : bytes;
    const url = URL.createObjectURL(new Blob([plain], { type: mime || 'application/octet-stream' }));
    S.mediaCache.set(cacheKey, url);
    return url;
  }

  async function encryptMediaBytes(bytes) {
    return E().encryptBytes(bytes);
  }

  /* ---------- call signalling ---------- */
  async function encryptSignal(peerId, obj) {
    return encryptFor(peerId, JSON.stringify(obj));
  }
  async function decryptSignal(peerId, envelope) {
    return JSON.parse(await decryptFrom(peerId, envelope));
  }

  /* ---------- verification ---------- */
  async function safetyNumberFor(peerId) {
    let ik = peerIdentityKey(peerId);
    if (!ik) {
      try { ik = (await bundleFor(peerId)).identityKey; } catch (e) { return null; }
    }
    return E().safetyNumber(S.identity.ikPub, ik);
  }
  const callCode = (a, b) => E().callCode(a, b);
  const fingerprintFromSdp = (sdp) => E().fingerprintFromSdp(sdp);

  /* ---------- key message mailbox ---------- */
  async function collectKeyMessages() {
    const out = await S.api('/api/keymsg').catch(() => null);
    if (!out || !out.messages || !out.messages.length) return 0;
    const done = [];
    const applied = [];
    for (const m of out.messages) {
      try {
        const res = await applyKeyMessage(m.from, m.envelope);
        applied.push(res);
      } catch (e) { S.lastError = e.message; }
      done.push(m.id);
    }
    if (done.length) await S.api('/api/keymsg/ack', { method: 'POST', body: { ids: done } }).catch(() => null);
    return applied;
  }

  root.MJDUpE2EE = root.MJDUpE2EE; // the protocol module stays where it is
  root.E2EE = {
    boot, publishKeys, bundleFor, encryptFor, decryptFrom,
    ensureGroupKeys, applyKeyMessage, collectKeyMessages,
    encryptMessage, decryptMessage, decryptHistory,
    mediaBlobUrl, encryptMediaBytes,
    encryptSignal, decryptSignal,
    safetyNumberFor, callCode, fingerprintFromSdp,
    peerIdentityKey,
    state: S,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
