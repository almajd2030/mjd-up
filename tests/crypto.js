'use strict';
/* Protocol tests for the MJD Up end-to-end encryption layer.
   Runs the browser module in Node with libsodium and a memory-backed store, so the same code the
   app loads is the code under test. */
const path = require('path');
const sodium = require('libsodium-wrappers');
const E = require(path.join(__dirname, '..', 'web', 'e2ee.js'));

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
};
const throws = async (fn) => { try { await fn(); return false; } catch (e) { return true; } };

function memStore() {
  const m = new Map();
  return E.makeStore({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) });
}

(async () => {
  await E.init(sodium);

  // ---- identity and bundle ----
  const idA = E.createIdentity(5);
  const idB = E.createIdentity(5);
  const bundleB = E.publicBundle(idB);
  check('a bundle carries the identity key, a signed prekey and one-time prekeys',
    bundleB.identityKey && bundleB.signedPreKey.signature && bundleB.oneTimePreKeys.length === 5,
    JSON.stringify({ opks: bundleB.oneTimePreKeys.length }));
  check('the signed prekey verifies against the identity key', E.verifySignedPreKey(bundleB) === true);

  const tampered = JSON.parse(JSON.stringify(bundleB));
  tampered.signedPreKey.publicKey = E.publicBundle(E.createIdentity(1)).signedPreKey.publicKey;
  check('a swapped signed prekey fails verification', E.verifySignedPreKey(tampered) === false);

  // ---- 1:1 session ----
  const storeA = memStore();
  const storeB = memStore();
  const opk = bundleB.oneTimePreKeys[0];
  const env1 = await E.encryptForPeer({
    store: storeA, userId: 'A', peerId: 'B', identity: idA, bundle: bundleB,
    opkPublicB64: opk.publicKey, opkId: opk.id, plaintext: 'أهلاً بيك يا سارة',
  });
  check('the first message is a prekey message that names the keys it used',
    env1.prekey && env1.prekey.opkId === opk.id && env1.prekey.spkId === bundleB.signedPreKey.id,
    JSON.stringify({ t: env1.t, opkId: env1.prekey.opkId }));

  const plain1 = await E.decryptFromPeer({ store: storeB, userId: 'B', peerId: 'A', identity: idB, envelope: env1 });
  check('the other side decrypts the first message', plain1 === 'أهلاً بيك يا سارة', plain1);

  const env2 = await E.encryptForPeer({
    store: storeB, userId: 'B', peerId: 'A', identity: idB, plaintext: 'أهلاً بيك، وصلت',
  });
  const plain2 = await E.decryptFromPeer({ store: storeA, userId: 'A', peerId: 'B', identity: idA, envelope: env2 });
  check('the reply comes back on the same session', plain2 === 'أهلاً بيك، وصلت', plain2);
  check('later messages are not prekey messages', !env2.prekey);

  // ---- a long conversation with ratchet steps in both directions ----
  let ok = true;
  for (let i = 0; i < 40; i++) {
    const fromA = i % 2 === 0;
    const text = 'رسالة رقم ' + i;
    if (fromA) {
      const e = await E.encryptForPeer({ store: storeA, userId: 'A', peerId: 'B', identity: idA, plaintext: text });
      const got = await E.decryptFromPeer({ store: storeB, userId: 'B', peerId: 'A', identity: idB, envelope: e });
      if (got !== text) { ok = false; break; }
    } else {
      const e = await E.encryptForPeer({ store: storeB, userId: 'B', peerId: 'A', identity: idB, plaintext: text });
      const got = await E.decryptFromPeer({ store: storeA, userId: 'A', peerId: 'B', identity: idA, envelope: e });
      if (got !== text) { ok = false; break; }
    }
  }
  check('40 messages in both directions keep decrypting (DH ratchet steps included)', ok);

  // ---- out of order ----
  const batch = [];
  for (let i = 0; i < 4; i++) {
    batch.push(await E.encryptForPeer({ store: storeA, userId: 'A', peerId: 'B', identity: idA, plaintext: 'مؤجل ' + i }));
  }
  const outOfOrder = [];
  for (const idx of [2, 0, 3, 1]) {
    outOfOrder.push(await E.decryptFromPeer({ store: storeB, userId: 'B', peerId: 'A', identity: idB, envelope: batch[idx] }));
  }
  check('messages that arrive out of order still decrypt', outOfOrder.join(',') === 'مؤجل 2,مؤجل 0,مؤجل 3,مؤجل 1', outOfOrder.join(','));

  // ---- tampering ----
  const envT = await E.encryptForPeer({ store: storeA, userId: 'A', peerId: 'B', identity: idA, plaintext: 'رسالة سليمة' });
  const flipped = JSON.parse(JSON.stringify(envT));
  const raw = E._internal.unb64(flipped.ct);
  raw[3] ^= 0x01;
  flipped.ct = E._internal.b64(raw);
  check('a modified ciphertext is rejected', await throws(() => E.decryptFromPeer({ store: storeB, userId: 'B', peerId: 'A', identity: idB, envelope: flipped })));

  const envT2 = await E.encryptForPeer({ store: storeA, userId: 'A', peerId: 'B', identity: idA, plaintext: 'رسالة سليمة' });
  const moved = JSON.parse(JSON.stringify(envT2));
  moved.n = moved.n + 7;
  check('a message whose counter was edited is rejected', await throws(() => E.decryptFromPeer({ store: storeB, userId: 'B', peerId: 'A', identity: idB, envelope: moved })));

  // ---- forward secrecy: old keys are dropped, and a state snapshot cannot follow the conversation ----
  const storeA2 = memStore();
  const storeB2 = memStore();
  const b2 = E.publicBundle(idB);
  const first = await E.encryptForPeer({
    store: storeA2, userId: 'A', peerId: 'B', identity: idA, bundle: b2,
    opkPublicB64: b2.oneTimePreKeys[1].publicKey, opkId: b2.oneTimePreKeys[1].id, plaintext: 'أول رسالة',
  });
  await E.decryptFromPeer({ store: storeB2, userId: 'B', peerId: 'A', identity: idB, envelope: first });
  const snapshot = JSON.parse(JSON.stringify(storeB2.get('e2ee.session.B.A')));
  check('an already-read message cannot be replayed to the same state',
    await throws(() => E.decryptFromPeer({ store: storeB2, userId: 'B', peerId: 'A', identity: idB, envelope: first })));
  // ratchet forward twice so the snapshot's DH key is retired, then check the snapshot cannot follow
  const reply = await E.encryptForPeer({ store: storeB2, userId: 'B', peerId: 'A', identity: idB, plaintext: 'رد' });
  await E.decryptFromPeer({ store: storeA2, userId: 'A', peerId: 'B', identity: idA, envelope: reply });
  const m2 = await E.encryptForPeer({ store: storeA2, userId: 'A', peerId: 'B', identity: idA, plaintext: 'تاني' });
  await E.decryptFromPeer({ store: storeB2, userId: 'B', peerId: 'A', identity: idB, envelope: m2 });
  const reply2 = await E.encryptForPeer({ store: storeB2, userId: 'B', peerId: 'A', identity: idB, plaintext: 'رد تاني' });
  await E.decryptFromPeer({ store: storeA2, userId: 'A', peerId: 'B', identity: idA, envelope: reply2 });
  const afterStep = await E.encryptForPeer({ store: storeA2, userId: 'A', peerId: 'B', identity: idA, plaintext: 'بعد خطوة الترتيب' });
  const restored = memStore();
  restored.set('e2ee.session.B.A', snapshot);
  restored.set('e2ee.peer.B.A', storeB2.get('e2ee.peer.B.A'));
  check('a saved copy of an old state cannot read messages sent after the conversation ratcheted past it',
    await throws(() => E.decryptFromPeer({ store: restored, userId: 'B', peerId: 'A', identity: idB, envelope: afterStep })));
  const live = await E.decryptFromPeer({ store: storeB2, userId: 'B', peerId: 'A', identity: idB, envelope: afterStep });
  check('the live state reads that message normally', live === 'بعد خطوة الترتيب', live);

  // ---- identity change is surfaced, not silently accepted ----
  const idEvil = E.createIdentity(2);
  const evilBundle = E.publicBundle(idEvil);
  const evilFirst = await E.encryptForPeer({
    store: memStore(), userId: 'E', peerId: 'B', identity: idEvil, bundle: E.publicBundle(idB),
    opkPublicB64: b2.oneTimePreKeys[2].publicKey, opkId: b2.oneTimePreKeys[2].id, plaintext: 'أنا محمود',
  });
  check('a different identity claiming the same contact is refused',
    await throws(() => E.decryptFromPeer({ store: storeB2, userId: 'B', peerId: 'A', identity: idB, envelope: evilFirst })));

  // ---- safety number ----
  const sn1 = E.safetyNumber(idA.ikPub, idB.ikPub);
  const sn2 = E.safetyNumber(idB.ikPub, idA.ikPub);
  check('the safety number is the same on both sides and 12 groups of 5 digits',
    sn1 === sn2 && /^\d{5}( \d{5}){11}$/.test(sn1), sn1);
  check('the safety number changes when an identity key changes',
    E.safetyNumber(idEvil.ikPub, idB.ikPub) !== sn1);

  // ---- media ----
  const bytes = new Uint8Array(200 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37) % 251;
  const enc = E.encryptBytes(bytes);
  check('media is encrypted into a different byte stream', enc.data.length > bytes.length && !E._internal.concat([enc.data]).slice(0, 64).every((v, i) => v === bytes[i]),
    'in=' + bytes.length + ' out=' + enc.data.length);
  const back = E.decryptBytes(enc.key, enc.header, enc.data);
  check('media decrypts back byte for byte', back.length === bytes.length && back.every((v, i) => v === bytes[i]));
  const broken = new Uint8Array(enc.data);
  broken[10] ^= 0xff;
  check('tampered media is rejected', (() => { try { E.decryptBytes(enc.key, enc.header, broken); return false; } catch (e) { return true; } })());
  check('media needs its own key: a wrong key is rejected', (() => {
    const other = E.encryptBytes(bytes);
    try { E.decryptBytes(other.key, enc.header, enc.data); return false; } catch (e) { return true; }
  })());

  // ---- groups: sender keys ----
  const conv = 'c_group_demo';
  const storeG = { A: memStore(), B: memStore(), C: memStore() };
  const skdm = await E.senderKeyDistribution(storeG.A, 'A', conv);
  await E.applySenderKey(storeG.B, 'B', conv, 'A', skdm);
  await E.applySenderKey(storeG.C, 'C', conv, 'A', skdm);
  const g1 = await E.encryptGroup({ store: storeG.A, userId: 'A', convId: conv, plaintext: 'أهلاً بالمجموعة' });
  const g1b = await E.decryptGroup({ store: storeG.B, userId: 'B', convId: conv, fromUserId: 'A', envelope: g1 });
  const g1c = await E.decryptGroup({ store: storeG.C, userId: 'C', convId: conv, fromUserId: 'A', envelope: g1 });
  check('a group message decrypts for every member who received the sender key', g1b === 'أهلاً بالمجموعة' && g1c === g1b);

  const g2 = await E.encryptGroup({ store: storeG.A, userId: 'A', convId: conv, plaintext: 'رسالة تانية' });
  const g3 = await E.encryptGroup({ store: storeG.A, userId: 'A', convId: conv, plaintext: 'رسالة تالتة' });
  const order = [];
  order.push(await E.decryptGroup({ store: storeG.B, userId: 'B', convId: conv, fromUserId: 'A', envelope: g3 }));
  order.push(await E.decryptGroup({ store: storeG.B, userId: 'B', convId: conv, fromUserId: 'A', envelope: g2 }));
  check('group messages that arrive out of order still decrypt', order.join(',') === 'رسالة تالتة,رسالة تانية', order.join(','));

  const forged = JSON.parse(JSON.stringify(g2));
  forged.ct = E._internal.b64((() => { const b = E._internal.unb64(g2.ct); b[0] ^= 0xff; return b; })());
  check('a forged group message is rejected on the signature',
    await throws(() => E.decryptGroup({ store: storeG.C, userId: 'C', convId: conv, fromUserId: 'A', envelope: forged })));

  const outsider = memStore();
  check('someone who never received the sender key cannot read the group',
    await throws(() => E.decryptGroup({ store: outsider, userId: 'X', convId: conv, fromUserId: 'A', envelope: g1 })));

  const wrongConv = 'c_other';
  check('a sender key is bound to its group: replaying it into another group fails',
    await throws(() => E.decryptGroup({ store: storeG.B, userId: 'B', convId: wrongConv, fromUserId: 'A', envelope: g1 })));

  // ---- calls ----
  const sdpA = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=fingerprint:sha-256 AB:CD:EF:01:23\r\n';
  const sdpB = 'v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=fingerprint:sha-256 11:22:33:44:55\r\n';
  const fpA = E.fingerprintFromSdp(sdpA);
  const fpB = E.fingerprintFromSdp(sdpB);
  check('the DTLS fingerprint is read out of the call description', fpA === 'sha-256 AB:CD:EF:01:23' && fpB === 'sha-256 11:22:33:44:55', fpA + ' / ' + fpB);
  check('both sides compute the same 6-digit call code', E.callCode(fpA, fpB) === E.callCode(fpB, fpA) && /^\d{6}$/.test(E.callCode(fpA, fpB)), E.callCode(fpA, fpB));
  check('the call code changes when a fingerprint changes', E.callCode(fpA, fpB) !== E.callCode(fpA, 'sha-256 99:99'));

  const pass = results.filter((r) => r.ok).length;
  console.log(`\n=== ${pass}/${results.length} crypto checks passed ===`);
  require('fs').writeFileSync(path.join(__dirname, 'crypto-results.json'), JSON.stringify({ pass, total: results.length, results }, null, 2));
  process.exitCode = pass === results.length ? 0 : 1;
})().catch((e) => { console.error('CRYPTO TEST CRASH', e); process.exitCode = 2; });
