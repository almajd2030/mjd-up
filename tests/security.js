'use strict';
/* Defensive checks for an invitation-only pilot.
   Covers: fail-closed bootstrap with no admin provisioned, local provisioning, single-use invites,
   registration limits, authorization boundaries, and the exact scope of account deletion. */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const sodium = require('libsodium-wrappers');
const E = require(path.join(__dirname, '..', 'web', 'e2ee.js'));

const PORT = 8796;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA = path.join(__dirname, 'tmp-security-data');
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: !!ok, extra }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`); };

async function req(method, p, body, token, raw) {
  const headers = {};
  if (body && !raw) headers['content-type'] = 'application/json';
  if (raw) headers['content-type'] = 'application/octet-stream';
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(BASE + p, { method, headers, body: raw ? body : (body ? JSON.stringify(body) : undefined) });
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

async function startServer() {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), WISAAL_TLS: '0', WISAAL_INVITE_ONLY: '1', WISAAL_DATA: DATA,
      WISAAL_USER_QUOTA_BYTES: '2000', WISAAL_TURN_URL: 'turn:127.0.0.1:3478', WISAAL_TURN_SECRET: 's3cret-test' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve) => {
    srv.stdout.on('data', (d) => { if (String(d).includes('wisaal server')) resolve(); });
    setTimeout(resolve, 6000);
  });
  return srv;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function memStore() {
  const m = new Map();
  return E.makeStore({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) });
}
function wsSendAs(token, payload, want) {
  return new Promise((resolve) => {
    const WebSocket = require('ws');
    const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws?token=' + token);
    ws.on('open', () => ws.send(JSON.stringify(payload)));
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.type === want) { ws.close(); resolve(m); }
      if (m.type === 'error') { ws.close(); resolve(m); }
    });
    setTimeout(() => { try { ws.close(); } catch {} resolve(null); }, 5000);
  });
}

(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });

  // 1. unprovisioned server fails closed
  let srv = await startServer();
  try {
    const first = await req('POST', '/api/register', { phone: '+201000000901', displayName: 'First', password: 'passw0rd' });
    check('an unprovisioned server refuses even the first registration', first.status === 503, 'status=' + first.status + ' ' + JSON.stringify(first.json));
    const health = await req('GET', '/api/health');
    check('no account was created by the attempt', health.json.users === 0, 'users=' + health.json.users);
  } finally { srv.kill(); await sleep(400); }

  // 2. explicit local provisioning
  const prov = require('child_process').spawnSync(process.execPath, [
    path.join(__dirname, '..', 'tools', 'provision-admin.js'),
    '--data', DATA, '--phone', '+201000000901', '--name', 'Admin', '--password', 'adminpass123',
  ], { encoding: 'utf8' });
  check('admin can be provisioned locally on the host', prov.status === 0, (prov.stdout || prov.stderr || '').trim().slice(0, 80));

  srv = await startServer();
  try {
    const login = await req('POST', '/api/login', { phone: '+201000000901', password: 'adminpass123' });
    check('the provisioned admin can sign in', login.status === 200 && login.json.user.isAdmin === true, 'status=' + login.status);
    const adminToken = login.json.token;
    const adminId = login.json.user.id;

    const anon = await req('POST', '/api/register', { phone: '+201000000902', displayName: 'Stranger', password: 'passw0rd' });
    check('registration without an invite is refused', anon.status === 403, 'status=' + anon.status);

    const invite = await req('POST', '/api/invites', { label: 'pilot-1', ttlHours: 24 }, adminToken);
    const code = invite.json && invite.json.invite && invite.json.invite.code;
    check('admin can issue a single-use invite', invite.status === 200 && /^[A-F0-9]{8}$/.test(code || ''), String(code));

    const bad = await req('POST', '/api/register', { phone: '+201000000902', displayName: 'Stranger', password: 'passw0rd', invite: 'ZZZZZZZZ' });
    check('a wrong invite code is refused', bad.status === 403, 'status=' + bad.status);

    const member = await req('POST', '/api/register', { phone: '+201000000902', displayName: 'Member', password: 'passw0rd', invite: code });
    check('a valid invite lets exactly one account in', member.status === 200, 'status=' + member.status);
    const memberToken = member.json.token;
    const memberId = member.json.user.id;

    const reuse = await req('POST', '/api/register', { phone: '+201000000903', displayName: 'Second', password: 'passw0rd', invite: code });
    check('the same invite cannot be used twice', reuse.status === 403, 'status=' + reuse.status);

    // a revoked invite must not let anyone in
    const doomed = await req('POST', '/api/invites', { label: 'revoked-1' }, adminToken);
    const doomedCode = doomed.json.invite.code;
    const rev = await req('DELETE', '/api/invites/' + doomedCode, null, adminToken);
    check('admin can revoke an unused invite', rev.status === 200 && rev.json.revoked === doomedCode, JSON.stringify(rev.json));
    const afterRevoke = await req('POST', '/api/register', { phone: '+201000000905', displayName: 'Late', password: 'passw0rd', invite: doomedCode });
    check('a revoked invite is refused', afterRevoke.status === 403, 'status=' + afterRevoke.status);

    const notAdmin = await req('POST', '/api/invites', { label: 'sneaky' }, memberToken);
    check('a normal member cannot issue invites', notAdmin.status === 403, 'status=' + notAdmin.status);

    let limited = null;
    for (let i = 0; i < 14; i++) {
      limited = await req('POST', '/api/register', { phone: '+20100000095' + i, displayName: 'Spam' + i, password: 'passw0rd' });
      if (limited.status === 429) break;
    }
    check('registration is rate limited per network', limited && limited.status === 429, 'status=' + (limited && limited.status));

    // 3. conversation and messages both ways, then deletion scope
    const conv = await req('POST', '/api/conversations/direct', { userId: memberId }, adminToken);
    const convId = conv.json.conversation.id;
    await req('POST', '/api/conversations/direct', { userId: login.json.user.id }, memberToken);

    // both sides publish encryption keys, exactly as the app does on sign-in
    await E.init(sodium);
    const idAdmin = E.createIdentity(5);
    const idMember = E.createIdentity(5);
    const kAdmin = await req('POST', '/api/keys', E.publicBundle(idAdmin), adminToken);
    const kMember = await req('POST', '/api/keys', E.publicBundle(idMember), memberToken);
    check('both accounts can publish their public keys', kAdmin.status === 200 && kMember.status === 200, kAdmin.status + '/' + kMember.status);

    const storeAdmin = memStore();
    const storeMember = memStore();
    async function envelopeFor(token, userId, identity, store, peerId, text) {
      const b = await req('GET', '/api/keys/' + peerId, null, token);
      const opk = b.json.oneTimePreKey;
      return E.encryptForPeer({
        store, userId, peerId, identity, bundle: b.json,
        opkPublicB64: opk ? opk.publicKey : null, opkId: opk ? opk.id : null, plaintext: text,
      });
    }

    const plainTry = await wsSendAs(memberToken, { type: 'send', conversationId: convId, kind: 'text', body: 'كلام مكشوف' }, 'sent');
    check('a plaintext message is refused by the server', plainTry && plainTry.type === 'error' && plainTry.code === 'e2ee_required', JSON.stringify(plainTry));

    // the member writes one message and uploads one file
    const media = await req('POST', '/api/upload', Buffer.from('member-file'), memberToken, true);
    const memberMediaId = media.json.media.id;
    const memberSend = await new Promise((resolve) => {
      const WebSocket = require('ws');
      const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws?token=' + memberToken);
      ws.on('open', async () => {
        const env = await envelopeFor(memberToken, memberId, idMember, storeMember, login.json.user.id, JSON.stringify({ body: '', media: { id: memberMediaId } }));
        ws.send(JSON.stringify({ type: 'send', conversationId: convId, kind: 'voice', mediaId: memberMediaId, envelope: env }));
      });
      ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'sent') { ws.close(); resolve(true); } });
      setTimeout(() => { try { ws.close(); } catch {} resolve(false); }, 4000);
    });
    check('member can post into the conversation', memberSend === true);
    // the admin writes one message of their own
    const adminMedia = await req('POST', '/api/upload', Buffer.from('admin-file'), adminToken, true);
    const adminMediaId = adminMedia.json.media.id;
    const adminSend = await new Promise((resolve) => {
      const WebSocket = require('ws');
      const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws?token=' + adminToken);
      ws.on('open', async () => {
        const env = await envelopeFor(adminToken, login.json.user.id, idAdmin, storeAdmin, memberId, JSON.stringify({ body: 'كلام الأدمن' }));
        ws.send(JSON.stringify({ type: 'send', conversationId: convId, kind: 'text', envelope: env }));
      });
      ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'sent') { ws.close(); resolve(true); } });
      setTimeout(() => { try { ws.close(); } catch {} resolve(false); }, 4000);
    });
    check('admin can post their own message', adminSend === true);

    // per-account storage quota
    const tooBig = await req('POST', '/api/upload', Buffer.alloc(3000, 7), memberToken, true);
    check('an upload that exceeds the account quota is refused', tooBig.status === 413, 'status=' + tooBig.status + ' ' + JSON.stringify(tooBig.json));

    // call setup flood
    const callFlood = await new Promise((resolve) => {
      const WebSocket = require('ws');
      const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws?token=' + memberToken);
      let limited = 0;
      ws.on('open', () => {
        for (let i = 0; i < 25; i++) ws.send(JSON.stringify({ type: 'call-offer', to: adminId, sdp: { type: 'offer', sdp: 'v=0' } }));
      });
      ws.on('message', (d) => {
        const m = JSON.parse(String(d));
        if (m.type === 'error' && m.code === 'call_rate_limited') limited++;
      });
      setTimeout(() => { try { ws.close(); } catch {} resolve(limited); }, 2500);
    });
    check('a flood of call attempts is rate limited', callFlood >= 1, 'refusals=' + callFlood);

    // time-limited relay credentials (coturn REST scheme)
    const crypto = require('crypto');
    const ice = await req('GET', '/api/ice', null, memberToken);
    const turn = (ice.json.iceServers || []).find((s) => s.username && s.credential && s.ttl);
    const expected = turn ? crypto.createHmac('sha1', 's3cret-test').update(turn.username).digest('base64') : '';
    const expiry = turn ? Number(String(turn.username).split(':')[0]) : 0;
    check('relay credentials are short-lived and signed, not a shared static password',
      !!turn && turn.credential === expected && expiry > Date.now() / 1000 && expiry <= Date.now() / 1000 + 3700,
      JSON.stringify({ hasTurn: !!turn, ttl: turn && turn.ttl, signed: turn && turn.credential === expected }));

    const wrong = await req('POST', '/api/account/delete', { password: 'nope' }, memberToken);
    check('deletion needs the correct password', wrong.status === 403, 'status=' + wrong.status);

    const del = await req('POST', '/api/account/delete', { password: 'passw0rd' }, memberToken);
    check('the owner can delete their account', del.status === 200 && del.json.deleted === true, JSON.stringify(del.json));
    check('deletion reports what it removed', del.json.removedOwnMessages === 1, 'ownMessages=' + del.json.removedOwnMessages);

    const afterToken = await req('GET', '/api/me', null, memberToken);
    check('the deleted account session stops working', afterToken.status === 401, 'status=' + afterToken.status);

    const history = await req('GET', '/api/conversations/' + convId + '/messages', null, adminToken);
    const survived = (history.json.messages || []).filter((m) => m.from === login.json.user.id);
    check("the other person's own message survives the deletion", survived.length === 1, 'adminMessages=' + survived.length);
    check("the deleted person's messages are gone", !history.json.messages.some((m) => m.from === memberId), 'from-deleted=' + history.json.messages.filter((m) => m.from === memberId).length);

    const memberMedia = await req('GET', '/api/media/' + memberMediaId + '?token=' + adminToken);
    check("the deleted person's attachment is removed", memberMedia.status === 404, 'status=' + memberMedia.status);
    const adminMediaAfter = await req('GET', '/api/media/' + adminMediaId + '?token=' + adminToken);
    check("the other person's attachment stays", adminMediaAfter.status === 200, 'status=' + adminMediaAfter.status);

    const card = await req('GET', '/api/users/' + memberId + '/card', null, adminToken);
    check('the deleted user is gone from the directory', card.status === 404, 'status=' + card.status);

    const pass = results.filter((r) => r.ok).length;
    console.log(`\n=== ${pass}/${results.length} security checks passed ===`);
    fs.writeFileSync(path.join(__dirname, 'security-results.json'), JSON.stringify({ pass, total: results.length, results }, null, 2));
    process.exitCode = pass === results.length ? 0 : 1;
  } catch (e) {
    console.error('SECURITY TEST CRASH', e);
    process.exitCode = 2;
  } finally {
    srv.kill();
    await sleep(300);
    fs.rmSync(DATA, { recursive: true, force: true });
  }
})();
