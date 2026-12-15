'use strict';
/*
  Wisaal prototype server (v2)
  Identity = phone number in international format. Conversations are either direct (exactly two
  members) or groups the members deliberately create. Every read and every write is checked
  against conversation membership on the server; the UI hiding a chat is not the access control.
  No external accounts, no third-party services except public STUN for WebRTC.
*/
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const webpush = require('web-push');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const DATA = process.env.WISAAL_DATA || path.join(ROOT, 'data');
const MEDIA = path.join(DATA, 'media');
const DB_FILE = path.join(DATA, 'db.json');
const { createStore } = require('./store');
const MAX_UPLOAD = 60 * 1024 * 1024;
const USER_QUOTA_BYTES = Number(process.env.WISAAL_USER_QUOTA_BYTES || 200 * 1024 * 1024);

const STORE = createStore(process.env);
if (STORE.kind === 'file') fs.mkdirSync(MEDIA, { recursive: true });

let db = { users: {}, sessions: {}, conversations: {}, messages: [], pushSubs: {}, vapid: null, calls: [], media: {}, pushLog: [], invites: {}, keys: {}, keyMsgs: {} };
const REQUIRE_E2EE = process.env.WISAAL_REQUIRE_E2EE !== '0';
const MAX_ENVELOPE = 64 * 1024;
const INVITE_ONLY = process.env.WISAAL_INVITE_ONLY === '1';
// One-time bootstrap for a host where you cannot run a shell (a PaaS). It only ever creates the
// FIRST administrator, only with the secret set on the server, and never again once one exists.
const BOOTSTRAP_TOKEN = process.env.WISAAL_BOOTSTRAP_TOKEN || '';
// the document comes from the configured store: a local file, or Postgres when WISAAL_DB_URL is set
function ensureVapid() {
  if (!db.vapid || !db.vapid.publicKey) db.vapid = webpush.generateVAPIDKeys();
  webpush.setVapidDetails('mailto:wisaal@example.invalid', db.vapid.publicKey, db.vapid.privateKey);
}
const loaded = STORE.load().then((doc) => {
  if (doc) db = Object.assign(db, doc);
  ensureVapid();            // the stored document may predate the keys, or carry null
  return doc;
}).catch((e) => { console.error('store load failed:', e.message); ensureVapid(); return null; });
ensureVapid();

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    STORE.save(db).catch((e) => console.error('save failed', e.message));
  }, 120);
}

/* Crude but real limits: enough to stop a stranger hammering a small pilot box. */
const buckets = new Map();
function rateLimit(key, limit, windowMs) {
  const t = Date.now();
  let b = buckets.get(key);
  if (!b || t - b.start > windowMs) { b = { start: t, n: 0 }; buckets.set(key, b); }
  b.n++;
  return b.n <= limit;
}
const clientIp = (req) => (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : (req.socket.remoteAddress || 'unknown'));
const rid = (n = 16) => crypto.randomBytes(n).toString('hex');
const now = () => Date.now();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  return { salt, hash: crypto.scryptSync(password, salt, 32).toString('hex') };
}
function checkPassword(password, rec) {
  if (!rec || !rec.salt) return false;
  const h = crypto.scryptSync(password, rec.salt, 32);
  const b = Buffer.from(rec.hash, 'hex');
  return h.length === b.length && crypto.timingSafeEqual(h, b);
}
const COUNTRY_CODES = ['+20','+966','+971','+965','+974','+973','+968','+962','+961','+964','+212','+213','+216','+218','+249','+1','+44','+49','+33','+90','+39','+34','+31','+32','+41','+43','+46','+47','+48','+30','+36','+40','+7','+55','+52','+54','+61','+62','+63','+65','+66','+81','+82','+84','+86','+91','+92','+94','+95','+98','+234','+254','+255','+256','+27','+233'];
function splitPhone(e164) {
  const digits = String(e164 || '').replace(/[^\d+]/g, '');
  let best = null;
  for (const c of COUNTRY_CODES) if (digits.startsWith(c) && (!best || c.length > best.length)) best = c;
  if (!best) best = '+' + digits.replace('+', '').slice(0, 2);
  return { cc: best, national: digits.slice(best.length) };
}
function displayPhone(e164) {
  const { cc, national } = splitPhone(e164);
  if (!national) return e164;
  const grouped = national.length === 10
    ? national.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3')
    : national.replace(/(\d{3})(?=\d)/g, '$1 ').trim();
  return cc + ' ' + grouped;
}
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, displayName: u.displayName, phone: u.phone, phoneDisplay: displayPhone(u.phone),
    avatarColor: u.avatarColor, createdAt: u.createdAt, isAdmin: !!u.isAdmin,
  };
}
function sanitizeLinks(l) {
  const out = {};
  const str = (v) => typeof v === 'string' ? v.trim() : '';
  const fb = str(l && l.facebook);
  if (/^https:\/\/(www\.)?(facebook|fb)\.com\/[A-Za-z0-9._\-]{3,}$/.test(fb)) out.facebook = fb;
  const wa = str(l && l.whatsapp);
  if (/^https:\/\/wa\.me\/\+?\d{6,16}$/.test(wa)) out.whatsapp = wa;
  const em = str(l && l.email);
  if (/^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(em) && em.length < 200) out.email = em;
  return out;
}
/* The caller card only ever carries what the account owner chose to share with this viewer. */
function cardFor(viewerId, target) {
  if (!target) return null;
  const p = target.profile || {};
  const shared = (p.shareWith || []).includes(viewerId);
  return {
    id: target.id,
    displayName: target.displayName,
    phoneDisplay: displayPhone(target.phone),
    linksShared: shared,
    links: shared ? (p.links || {}) : null,
  };
}

function userFromToken(token) {
  if (!token) return null;
  const uid = db.sessions[sha(token)];
  return uid ? db.users[uid] : null;
}
function conv(id) { return db.conversations[id] || null; }
function isMember(conversationId, userId) {
  const c = conv(conversationId);
  return !!(c && c.members.includes(userId));
}
function directKey(a, b) { return [a, b].sort().join('|'); }
function findDirect(a, b) {
  return Object.values(db.conversations).find((c) => c.type === 'direct' && c.directKey === directKey(a, b)) || null;
}
function convMessages(conversationId) { return db.messages.filter((m) => m.conversationId === conversationId); }

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.webm': 'audio/webm', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
};
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(WEB, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('not found');
  }
  const ext = path.extname(file).toLowerCase();
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=300',
  });
  fs.createReadStream(file).pipe(res);
}

/* ---------- realtime ---------- */
const sockets = new Map();
function sendTo(userId, obj) {
  const set = sockets.get(userId);
  if (!set) return 0;
  const data = JSON.stringify(obj);
  let n = 0;
  for (const ws of set) if (ws.readyState === 1) { ws.send(data); n++; }
  return n;
}
function isOnline(userId) { return (sockets.get(userId) || new Set()).size > 0; }
function fanout(conversation, payload, exceptUserId) {
  let delivered = 0;
  for (const m of conversation.members) {
    if (m === exceptUserId) continue;
    if (sendTo(m, payload) > 0) delivered++;
  }
  return delivered;
}
function conversationView(c, meId) {
  const msgs = convMessages(c.id);
  const last = msgs[msgs.length - 1] || null;
  const unread = msgs.filter((m) => m.from !== meId && !(m.readBy && m.readBy[meId])).length;
  return {
    id: c.id, type: c.type, name: c.name || null, createdAt: c.createdAt, createdBy: c.createdBy || null,
    departed: c.departed || null,
    members: c.members.map((id) => publicUser(db.users[id])).filter(Boolean),
    memberIds: c.members.slice(),
    online: c.type === 'direct' ? isOnline(c.members.find((m) => m !== meId)) : undefined,
    last, unread,
  };
}

async function pushTo(userId, payload) {
  const subs = db.pushSubs[userId] || [];
  db.pushLog = db.pushLog || [];
  db.pushLog.push({ to: userId, kind: payload.kind || 'message', ts: now(), title: payload.title || '', body: payload.body || '' });
  if (db.pushLog.length > 200) db.pushLog.splice(0, db.pushLog.length - 200);
  let sent = 0, attempted = 0, lastStatus = null, lastError = null;
  for (const sub of subs) {
    attempted++;
    try {
      const r = await webpush.sendNotification(sub, JSON.stringify(payload), { urgency: 'high', TTL: 60 });
      lastStatus = r && r.statusCode ? r.statusCode : 201;
      sent++;
    } catch (e) {
      lastStatus = e.statusCode || null;
      lastError = String(e.body || e.message || '').slice(0, 120);
      console.error('push attempt status=' + lastStatus + ' endpoint=' + String(sub.endpoint).slice(0, 48) + ' msg=' + lastError);
      if (e.statusCode === 404 || e.statusCode === 410) {
        db.pushSubs[userId] = subs.filter((s) => s.endpoint !== sub.endpoint);
        save();
      }
    }
  }
  return { sent, attempted, lastStatus, lastError };
}

const TLS_DIR = process.env.WISAAL_TLS_DIR || path.join(DATA, 'tls');
const useTls = fs.existsSync(path.join(TLS_DIR, 'server.pem')) && fs.existsSync(path.join(TLS_DIR, 'server.key')) && process.env.WISAAL_TLS !== '0';
const requestHandler = async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const p = url.pathname;
  try {
    if (p.startsWith('/api/')) {
      const token = req.headers.authorization ? String(req.headers.authorization).replace(/^Bearer\s+/i, '') : url.searchParams.get('token');
      const me = userFromToken(token);

      if (p === '/api/health') return json(res, 200, { ok: true, name: 'wisaal', version: 3, ts: now(), users: Object.keys(db.users).length, conversations: Object.keys(db.conversations).length,
        e2ee: { required: REQUIRE_E2EE, keysRegistered: Object.keys(db.keys || {}).length } });
      if (p === '/api/vapid') return json(res, 200, { publicKey: db.vapid.publicKey });

      if (p === '/api/bootstrap' && req.method === 'POST') {
        if (!BOOTSTRAP_TOKEN) return json(res, 404, { error: 'not found' });
        if (!rateLimit('boot:' + clientIp(req), 10, 60 * 60 * 1000)) return json(res, 429, { error: 'محاولات كتير.' });
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (String(body.token || '') !== BOOTSTRAP_TOKEN) return json(res, 403, { error: 'مش مسموح' });
        if (Object.values(db.users).some((u) => u.isAdmin)) return json(res, 409, { error: 'فيه أدمن موجود بالفعل' });
        const phone = String(body.phone || '').replace(/[\s\-()]/g, '');
        const displayName = String(body.displayName || 'Admin').trim().slice(0, 40);
        const password = String(body.password || '');
        if (!/^\+\d{8,15}$/.test(phone)) return json(res, 400, { error: 'رقم غير سليم' });
        if (displayName.length < 2) return json(res, 400, { error: 'الاسم قصير' });
        if (password.length < 10) return json(res, 400, { error: 'كلمة السر قصيرة' });
        if (Object.values(db.users).some((u) => u.phone === phone)) return json(res, 409, { error: 'الرقم ده عليه حساب' });
        const { salt, hash } = hashPassword(password);
        const id = 'u_' + crypto.randomBytes(8).toString('hex');
        db.users[id] = { id, phone, displayName, salt, hash, avatarColor: '#2DD4BF', createdAt: now(), isAdmin: true, provisionedLocally: false, bootstrapped: true };
        save();
        return json(res, 200, { ok: true, userId: id, phone });
      }

      if (p === '/api/register' && req.method === 'POST') {
        if (!rateLimit('reg:' + clientIp(req), 10, 60 * 60 * 1000)) return json(res, 429, { error: 'محاولات كتير من الشبكة دي. جرّب بعد شوية.' });
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const phone = String(body.phone || '').replace(/[\s\-()]/g, '');
        const displayName = String(body.displayName || '').trim();
        const password = String(body.password || '');
        if (!/^\+\d{8,15}$/.test(phone)) return json(res, 400, { error: 'رقم الموبايل لازم يبدأ بمفتاح الدولة، مثال +201012345678' });
        if (displayName.length < 2) return json(res, 400, { error: 'الاسم قصير' });
        if (password.length < 6) return json(res, 400, { error: 'كلمة السر لازم ٦ حروف على الأقل' });
        if (Object.values(db.users).some((u) => u.phone === phone)) return json(res, 409, { error: 'الرقم ده مسجل قبل كده، جرّب تدخل بيه' });
        const adminProvisioned = Object.values(db.users).some((u) => u.isAdmin);
        if (!adminProvisioned) {
          // Fail closed. Until an administrator is provisioned locally on this machine, the server
          // accepts no registrations at all, so a stranger who reaches it first cannot become admin.
          return json(res, 503, { error: 'السيرفر لسه ما اتعملوش إعداد. محتاج إعداد محلي للأدمن على الجهاز نفسه.' });
        }
        let invite = null;
        if (INVITE_ONLY) {
          const code = String(body.invite || '').trim().toUpperCase();
          invite = db.invites[code];
          if (!code || !invite) return json(res, 403, { error: 'التسجيل بدعوة بس. اكتب كود الدعوة.' });
          if (invite.usedBy) return json(res, 403, { error: 'الكود ده اتستخدم قبل كده.' });
          if (invite.expiresAt && invite.expiresAt < now()) return json(res, 403, { error: 'الكود ده انتهت صلاحيته.' });
        }
        const { salt, hash } = hashPassword(password);
        const colors = ['#2DD4BF', '#60A5FA', '#F472B6', '#FBBF24', '#A78BFA', '#FB923C'];
        const adminPhone = process.env.WISAAL_ADMIN_PHONE;
        const user = {
          id: 'u_' + rid(8), phone, displayName, salt, hash,
          avatarColor: colors[Object.keys(db.users).length % colors.length],
          createdAt: now(),
          isAdmin: !!adminPhone && adminPhone === phone,
        };
        if (invite) { invite.usedBy = user.id; invite.usedAt = now(); }
        db.users[user.id] = user;
        const t = rid(24);
        db.sessions[sha(t)] = user.id;
        save();
        return json(res, 200, { token: t, user: publicUser(user) });
      }

      if (p === '/api/login' && req.method === 'POST') {
        if (!rateLimit('login:' + clientIp(req), 20, 15 * 60 * 1000)) return json(res, 429, { error: 'محاولات دخول كتير. جرّب بعد ربع ساعة.' });
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const phone = String(body.phone || '').replace(/[\s\-()]/g, '');
        const user = Object.values(db.users).find((u) => u.phone === phone);
        if (!user || !checkPassword(String(body.password || ''), user)) return json(res, 401, { error: 'الرقم أو كلمة السر غلط' });
        const t = rid(24);
        db.sessions[sha(t)] = user.id;
        save();
        return json(res, 200, { token: t, user: publicUser(user) });
      }

      if (!me) return json(res, 401, { error: 'unauthorized' });

      if (p === '/api/me') {
        const conversations = Object.values(db.conversations)
          .filter((c) => c.members.includes(me.id))
          .map((c) => conversationView(c, me.id))
          .sort((a, b) => (b.last ? b.last.ts : b.createdAt) - (a.last ? a.last.ts : a.createdAt));
        const directory = Object.values(db.users).filter((u) => u.id !== me.id).map(publicUser);
        return json(res, 200, { user: publicUser(me), conversations, directory, vapidPublicKey: db.vapid.publicKey });
      }

      /* ---------- end-to-end encryption key directory ----------
         The server holds public keys only. It never sees a private key, a message body or a
         media key; envelopes and media leave it as ciphertext. */
      if (p === '/api/keys' && req.method === 'POST') {
        if (!rateLimit('keys:' + me.id, 30, 60 * 60 * 1000)) return json(res, 429, { error: 'محاولات كتير. استنى شوية.' });
        const body = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}');
        const okKey = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{20,120}$/.test(v);
        if (!okKey(body.identityKey) || !body.signedPreKey || !okKey(body.signedPreKey.publicKey) || !okKey(body.signedPreKey.signature)) {
          return json(res, 400, { error: 'مفاتيح غير سليمة' });
        }
        const prev = db.keys[me.id] || {};
        const opks = Array.isArray(body.oneTimePreKeys) ? body.oneTimePreKeys.filter((k) => k && Number.isInteger(k.id) && okKey(k.publicKey)).slice(0, 200) : [];
        db.keys[me.id] = {
          identityKey: body.identityKey,
          signedPreKey: { id: Number(body.signedPreKey.id) || 1, publicKey: body.signedPreKey.publicKey, signature: body.signedPreKey.signature },
          oneTimePreKeys: opks.length ? opks : (prev.oneTimePreKeys || []),
          updatedAt: now(),
        };
        save();
        return json(res, 200, { ok: true, oneTimePreKeys: db.keys[me.id].oneTimePreKeys.length });
      }
      if (p === '/api/keys/opk' && req.method === 'POST') {
        if (!rateLimit('keys:' + me.id, 30, 60 * 60 * 1000)) return json(res, 429, { error: 'محاولات كتير. استنى شوية.' });
        const body = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}');
        const k = db.keys[me.id];
        if (!k) return json(res, 409, { error: 'ارفع مفاتيحك الأول' });
        const add = (Array.isArray(body.oneTimePreKeys) ? body.oneTimePreKeys : []).filter((x) => x && Number.isInteger(x.id) && typeof x.publicKey === 'string').slice(0, 100);
        k.oneTimePreKeys = (k.oneTimePreKeys || []).concat(add).slice(-300);
        save();
        return json(res, 200, { oneTimePreKeys: k.oneTimePreKeys.length });
      }
      if (p === '/api/keys/me' && req.method === 'GET') {
        const k = db.keys[me.id];
        return json(res, 200, { registered: !!k, oneTimePreKeys: k ? (k.oneTimePreKeys || []).length : 0, updatedAt: k ? k.updatedAt : null });
      }
      if (p === '/api/keymsg' && req.method === 'POST') {
        if (!rateLimit('keymsg:' + me.id, 300, 60 * 60 * 1000)) return json(res, 429, { error: 'محاولات كتير. استنى شوية.' });
        const body = JSON.parse((await readBody(req, MAX_ENVELOPE + 4096)).toString('utf8') || '{}');
        if (!db.users[body.to]) return json(res, 404, { error: 'not found' });
        if (body.envelope == null) return json(res, 400, { error: 'مفيش ظرف' });
        const raw = typeof body.envelope === 'string' ? body.envelope : JSON.stringify(body.envelope);
        if (raw.length > MAX_ENVELOPE) return json(res, 413, { error: 'الظرف كبير أوي' });
        const box = db.keyMsgs[body.to] || (db.keyMsgs[body.to] = []);
        const rec = { id: 'km_' + rid(10), from: me.id, envelope: JSON.parse(raw), ts: now() };
        box.push(rec);
        if (box.length > 200) box.splice(0, box.length - 200);
        save();
        sendTo(body.to, { type: 'keymsg', from: me.id, envelope: rec.envelope, id: rec.id });
        return json(res, 200, { ok: true, id: rec.id });
      }
      if (p === '/api/keymsg' && req.method === 'GET') {
        return json(res, 200, { messages: (db.keyMsgs[me.id] || []).slice(-50) });
      }
      if (p === '/api/keymsg/ack' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
        db.keyMsgs[me.id] = (db.keyMsgs[me.id] || []).filter((m) => !ids.has(m.id));
        save();
        return json(res, 200, { ok: true, left: db.keyMsgs[me.id].length });
      }

      const mKeys = /^\/api\/keys\/([A-Za-z0-9_]+)$/.exec(p);
      if (mKeys && req.method === 'GET') {
        if (!rateLimit('bundle:' + me.id, 120, 60 * 60 * 1000)) return json(res, 429, { error: 'محاولات كتير. استنى شوية.' });
        const target = db.users[mKeys[1]];
        if (!target) return json(res, 404, { error: 'not found' });
        const k = db.keys[mKeys[1]];
        if (!k) return json(res, 404, { error: 'المستخدم ده لسه مظبطش مفاتيحه', code: 'no_keys' });
        const opk = (k.oneTimePreKeys || []).shift() || null;   // one-time means one use
        if (opk) save();
        return json(res, 200, {
          userId: mKeys[1], identityKey: k.identityKey, signedPreKey: k.signedPreKey,
          oneTimePreKey: opk, oneTimePreKeysLeft: (k.oneTimePreKeys || []).length,
        });
      }

      if (p === '/api/invites' && req.method === 'GET') {
        if (!me.isAdmin) return json(res, 403, { error: 'admin only' });
        const list = Object.values(db.invites).map((i) => ({
          code: i.code, label: i.label || '', createdAt: i.createdAt, expiresAt: i.expiresAt || null,
          used: !!i.usedBy, usedAt: i.usedAt || null,
        }));
        return json(res, 200, { inviteOnly: INVITE_ONLY, invites: list });
      }
      if (p === '/api/invites' && req.method === 'POST') {
        if (!me.isAdmin) return json(res, 403, { error: 'admin only' });
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const code = rid(4).toUpperCase();
        const ttlHours = Math.min(Math.max(Number(body.ttlHours) || 72, 1), 24 * 30);
        db.invites[code] = {
          code, label: String(body.label || '').slice(0, 40), createdBy: me.id,
          createdAt: now(), expiresAt: now() + ttlHours * 3600 * 1000,
        };
        save();
        return json(res, 200, { invite: db.invites[code], expiresInHours: ttlHours });
      }
      const mInv = /^\/api\/invites\/([A-Z0-9]{4,12})$/.exec(p);
      if (mInv && req.method === 'DELETE') {
        if (!me.isAdmin) return json(res, 403, { error: 'admin only' });
        delete db.invites[mInv[1]];
        save();
        return json(res, 200, { revoked: mInv[1] });
      }
      if (p === '/api/account/delete' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (!checkPassword(String(body.password || ''), me)) return json(res, 403, { error: 'كلمة السر غلط' });
        const uid = me.id;
        // Only what this account wrote is removed. Messages other people wrote stay where they are.
        const authored = db.messages.filter((m) => m.from === uid);
        const authoredIds = new Set(authored.map((m) => m.id));
        db.messages = db.messages.filter((m) => m.from !== uid);
        for (const m of db.messages) if (m.readBy) delete m.readBy[uid];
        let removedFiles = 0;
        for (const [mid, meta] of Object.entries(db.media)) {
          const stillUsed = db.messages.some((m) => m.mediaId === mid);
          if (meta.owner === uid && !stillUsed) {
            try { await STORE.deleteMedia(mid); removedFiles++; } catch {}
            delete db.media[mid];
          }
        }
        const affected = [];
        for (const [cid, c] of Object.entries(db.conversations)) {
          if (!c.members.includes(uid)) continue;
          c.members = c.members.filter((m) => m !== uid);
          affected.push({ id: cid, type: c.type });
          if (c.type === 'group') {
            if (c.members.length === 0) {
              db.messages = db.messages.filter((m) => m.conversationId !== cid);
              delete db.conversations[cid];
            } else {
              c.lastChange = now();
              for (const other of c.members) sendTo(other, { type: 'conversation-update', conversation: conversationView(c, other) });
            }
          } else {
            // A direct chat cannot exist with one member, so it goes with the account, and the other
            // person's list drops the row instead of keeping an empty shell of a deleted account.
            db.messages = db.messages.filter((m) => m.conversationId !== cid);
            delete db.conversations[cid];
            for (const other of c.members) sendTo(other, { type: 'conversation-update' });
          }
        }
        for (const [tok, owner] of Object.entries(db.sessions)) if (owner === uid) delete db.sessions[tok];
        delete db.pushSubs[uid];
        delete db.users[uid];
        save();
        return json(res, 200, {
          deleted: true,
          removedOwnMessages: authoredIds.size,
          removedFiles,
          conversationsAffected: affected,
          keptOthersMessages: db.messages.filter((m) => m.to === uid).length,
        });
      }
      if (p === '/api/profile' && req.method === 'GET') {
        return json(res, 200, {
          profile: { links: (me.profile && me.profile.links) || {}, shareWith: (me.profile && me.profile.shareWith) || [] },
          card: cardFor(me.id, me),
        });
      }
      if (p === '/api/profile' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const shareWith = Array.isArray(body.shareWith) ? body.shareWith.filter((id) => db.users[id] && id !== me.id) : [];
        me.profile = { links: sanitizeLinks(body.links), shareWith };
        save();
        return json(res, 200, { profile: me.profile, card: cardFor(me.id, me) });
      }
      const mCard = /^\/api\/users\/([\w-]+)\/card$/.exec(p);
      if (mCard && req.method === 'GET') {
        const target = db.users[mCard[1]];
        if (!target) return json(res, 404, { error: 'مستخدم غير معروف' });
        return json(res, 200, { card: cardFor(me.id, target) });
      }
      if (p === '/api/conversations/direct' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const other = db.users[body.userId];
        if (!other || other.id === me.id) return json(res, 400, { error: 'مستخدم غير معروف' });
        let c = findDirect(me.id, other.id);
        if (!c) {
          c = { id: 'c_' + rid(8), type: 'direct', members: [me.id, other.id], directKey: directKey(me.id, other.id), createdAt: now(), createdBy: me.id };
          db.conversations[c.id] = c;
          save();
          sendTo(other.id, { type: 'conversation-new', conversation: conversationView(c, other.id) });
        }
        return json(res, 200, { conversation: conversationView(c, me.id) });
      }

      if (p === '/api/conversations/group' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const name = String(body.name || '').trim();
        const ids = Array.isArray(body.memberIds) ? body.memberIds.filter((id) => db.users[id] && id !== me.id) : [];
        if (name.length < 2) return json(res, 400, { error: 'اسم المجموعة قصير' });
        if (ids.length < 1) return json(res, 400, { error: 'اختار عضو واحد على الأقل' });
        if (ids.length > 49) return json(res, 400, { error: 'الحد الأقصى ٥٠ عضو' });
        const members = [me.id, ...Array.from(new Set(ids))];
        const c = { id: 'g_' + rid(8), type: 'group', name: name.slice(0, 60), members, createdAt: now(), createdBy: me.id };
        db.conversations[c.id] = c;
        save();
        for (const m of members) if (m !== me.id) sendTo(m, { type: 'conversation-new', conversation: conversationView(c, m) });
        return json(res, 200, { conversation: conversationView(c, me.id) });
      }

      const mMembers = /^\/api\/conversations\/([\w-]+)\/members$/.exec(p);
      if (mMembers && req.method === 'POST') {
        const c = conv(mMembers[1]);
        if (!c) return json(res, 404, { error: 'المحادثة مش موجودة' });
        if (!c.members.includes(me.id)) return json(res, 403, { error: 'مش عضو في المحادثة دي' });
        if (c.type !== 'group') return json(res, 400, { error: 'المحادثة الفردية عضوين بس' });
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const ids = (Array.isArray(body.memberIds) ? body.memberIds : [body.userId]).filter((id) => db.users[id] && !c.members.includes(id));
        if (!ids.length) return json(res, 400, { error: 'مفيش عضو جديد' });
        if (c.members.length + ids.length > 50) return json(res, 400, { error: 'الحد الأقصى ٥٠ عضو' });
        c.members.push(...ids);
        save();
        for (const m of c.members) sendTo(m, { type: 'conversation-update', conversation: conversationView(c, m) });
        return json(res, 200, { conversation: conversationView(c, me.id) });
      }

      const mMsgs = /^\/api\/conversations\/([\w-]+)\/messages$/.exec(p);
      if (mMsgs && req.method === 'GET') {
        const c = conv(mMsgs[1]);
        if (!c) return json(res, 404, { error: 'المحادثة مش موجودة' });
        if (!c.members.includes(me.id)) return json(res, 403, { error: 'مش عضو في المحادثة دي' });
        const msgs = convMessages(c.id).slice(-500);
        const readIds = [];
        for (const m of msgs) {
          if (m.from !== me.id && !(m.readBy && m.readBy[me.id])) { m.readBy = Object.assign(m.readBy || {}, { [me.id]: now() }); readIds.push(m.id); }
        }
        if (readIds.length) {
          save();
          for (const other of c.members) if (other !== me.id) sendTo(other, { type: 'read', conversationId: c.id, by: me.id, ids: readIds });
        }
        return json(res, 200, { conversation: conversationView(c, me.id), messages: msgs });
      }

      if (p === '/api/upload' && req.method === 'POST') {
        if (!rateLimit('up:' + me.id, 120, 60 * 60 * 1000)) return json(res, 429, { error: 'رفعت ملفات كتير في وقت قصير.' });
        const usedBytes = Object.values(db.media).filter((m) => m.owner === me.id).reduce((n, m) => n + (m.size || 0), 0);
        if (usedBytes >= USER_QUOTA_BYTES) {
          return json(res, 413, { error: 'المساحة المخصصة لحسابك خلصت. امسح ملفات قديمة الأول.', usedBytes, quota: USER_QUOTA_BYTES });
        }
        const buf = await readBody(req, MAX_UPLOAD);
        if (usedBytes + buf.length > USER_QUOTA_BYTES) {
          return json(res, 413, { error: 'الملف أكبر من المساحة الباقية لحسابك.', usedBytes, quota: USER_QUOTA_BYTES });
        }
        const kind = String(req.headers['x-kind'] || 'file');
        const mime = String(req.headers['x-mime'] || 'application/octet-stream');
        const name = String(req.headers['x-name'] || 'file').replace(/[^\w.\-]+/g, '_').slice(0, 80);
        const id = 'm_' + rid(10);
        await STORE.putMedia(id, buf);
        db.media[id] = { id, kind, mime, name, size: buf.length, owner: me.id, ts: now(),
          duration: Number(req.headers['x-duration'] || 0) || null,
          encrypted: req.headers['x-encrypted'] === '1' };
        save();
        return json(res, 200, { media: db.media[id], url: '/api/media/' + id });
      }

      if (p.startsWith('/api/media/') && req.method === 'GET') {
        const id = p.split('/').pop();
        const meta = db.media[id];
        const bytes = meta ? await STORE.getMedia(id) : null;
        if (!meta || !bytes) return json(res, 404, { error: 'not found' });
        // media is only served to a member of a conversation the file was shared in
        const used = db.messages.find((m) => m.mediaId === id);
        if (used) {
          const c = conv(used.conversationId);
          if (!c || !c.members.includes(me.id)) return json(res, 403, { error: 'مش مسموح' });
        } else if (meta.owner !== me.id) {
          return json(res, 403, { error: 'مش مسموح' });
        }
        res.writeHead(200, { 'content-type': meta.mime, 'content-length': bytes.length, 'cache-control': 'private, max-age=86400' });
        return res.end(bytes);
      }

      if (p === '/api/push/subscribe' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (!body.subscription || !body.subscription.endpoint) return json(res, 400, { error: 'bad subscription' });
        db.pushSubs[me.id] = (db.pushSubs[me.id] || []).filter((s) => s.endpoint !== body.subscription.endpoint);
        db.pushSubs[me.id].push(body.subscription);
        save();
        return json(res, 200, { ok: true, devices: db.pushSubs[me.id].length });
      }
      // ring harness: the native test build polls this instead of holding a socket
      if (p === '/api/ring/poll' && req.method === 'GET') {
        const fresh = db.calls.filter((c) => c.to === me.id && c.state === 'ringing' && !c.notified && now() - c.startedAt < 40000);
        for (const c of fresh) c.notified = true;
        if (fresh.length) save();
        return json(res, 200, {
          calls: fresh.map((c) => {
            const u = db.users[c.from] || {};
            return { id: c.id, from: c.from, fromName: u.displayName || '', fromPhone: displayPhone(u.phone || ''), video: !!c.video, startedAt: c.startedAt };
          }),
          serverTime: now(),
        });
      }
      if (p === '/api/ring/decline' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const call = db.calls.find((c) => c.id === body.callId && c.to === me.id);
        if (call) { call.state = 'declined'; call.endedAt = now(); save(); sendTo(call.from, { type: 'call-end', callId: call.id, from: me.id }); }
        return json(res, 200, { ok: true });
      }
      if (p === '/api/debug/pushlog' && req.method === 'GET') {
        return json(res, 200, { entries: (db.pushLog || []).filter((e) => e.to === me.id) });
      }
      if (p === '/api/push/test' && req.method === 'POST') {
        return json(res, 200, await pushTo(me.id, { kind: 'test', title: 'MJD Up', body: 'إشعار تجريبي من سيرفر MJD Up' }));
      }
      if (p === '/api/ice') {
        // STUN only discovers addresses. Calls between two different networks, and especially
        // mobile carriers behind CGNAT, need a TURN relay. It is configured, never assumed.
        const servers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
        const turnUrl = process.env.WISAAL_TURN_URL;
        if (turnUrl) {
          const entry = { urls: turnUrl.split(',').map((u) => u.trim()).filter(Boolean) };
          const secret = process.env.WISAAL_TURN_SECRET;
          if (secret) {
            // coturn's time-limited credential scheme: the username carries the expiry, the
            // credential is an HMAC of it, so a leaked credential dies within the TTL.
            const ttl = Number(process.env.WISAAL_TURN_TTL || 3600);
            const username = Math.floor(now() / 1000) + ttl + ':' + me.id;
            entry.username = username;
            entry.credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
            entry.ttl = ttl;
          } else if (process.env.WISAAL_TURN_USER) {
            entry.username = process.env.WISAAL_TURN_USER;
            entry.credential = process.env.WISAAL_TURN_PASS || '';
          }
          servers.push(entry);
        }
        return json(res, 200, { iceServers: servers, relayConfigured: !!turnUrl });
      }
      return json(res, 404, { error: 'unknown endpoint' });
    }
    return serveStatic(req, res, p);
  } catch (e) {
    console.error('http error', p, e.message);
    return json(res, 500, { error: e.message });
  }
};

const server = useTls
  ? https.createServer({
      key: fs.readFileSync(path.join(TLS_DIR, 'server.key')),
      cert: fs.readFileSync(path.join(TLS_DIR, 'server.pem')),
    }, requestHandler)
  : http.createServer(requestHandler);

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const user = userFromToken(url.searchParams.get('token'));
  if (!user) { ws.send(JSON.stringify({ type: 'error', error: 'unauthorized' })); return ws.close(); }
  ws.userId = user.id;
  ws.visible = true;
  if (!sockets.has(user.id)) sockets.set(user.id, new Set());
  sockets.get(user.id).add(ws);

  const mine = Object.values(db.conversations).filter((c) => c.members.includes(user.id));
  for (const c of mine) for (const other of c.members) if (other !== user.id) sendTo(other, { type: 'presence', userId: user.id, online: true });
  ws.send(JSON.stringify({ type: 'ready', userId: user.id, serverTime: now() }));
  // a call that is still ringing is re-offered to the callee when their app connects (e.g. opened from a push)
  for (const call of db.calls) {
    if (call.to === user.id && call.state === 'ringing' && now() - call.startedAt < 40000 && call.sdp) {
      const caller = db.users[call.from];
      ws.send(JSON.stringify({ type: 'call-offer', callId: call.id, from: call.from, fromName: caller ? caller.displayName : '', card: cardFor(user.id, caller), video: call.video, sdp: call.sdp }));
    }
  }

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const t = msg.type;

    if (t === 'visibility') { ws.visible = msg.state === 'visible'; return; }

    if (t === 'send') {
      const c = conv(msg.conversationId);
      if (!c) return ws.send(JSON.stringify({ type: 'error', error: 'المحادثة مش موجودة' }));
      if (!c.members.includes(user.id)) return ws.send(JSON.stringify({ type: 'error', error: 'مش عضو في المحادثة دي', code: 'not_a_member' }));
      const kind = ['text', 'voice', 'video', 'image'].includes(msg.kind) ? msg.kind : 'text';
      let envelope = null;
      if (msg.envelope != null) {
        const raw = typeof msg.envelope === 'string' ? msg.envelope : JSON.stringify(msg.envelope);
        if (raw.length > MAX_ENVELOPE) return ws.send(JSON.stringify({ type: 'error', error: 'الرسالة كبيرة أوي' }));
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
        if (!parsed || !parsed.t) return ws.send(JSON.stringify({ type: 'error', error: 'الظرف المشفر مش سليم' }));
        envelope = parsed;
      }
      const plainBody = typeof msg.body === 'string' ? msg.body.slice(0, 8000) : '';
      if (!envelope && REQUIRE_E2EE) {
        return ws.send(JSON.stringify({ type: 'error', error: 'الرسايل لازم تكون مشفرة من الطرف للطرف.', code: 'e2ee_required' }));
      }
      const record = {
        id: 'msg_' + rid(8), conversationId: c.id, from: user.id, kind,
        body: envelope ? '' : plainBody,
        enc: envelope,
        mediaId: msg.mediaId || null, mediaMime: msg.mediaMime || null, duration: msg.duration || null,
        clientId: msg.clientId || null, ts: now(), readBy: {},
      };
      if (envelope) c.encrypted = true;
      db.messages.push(record);
      save();
      const delivered = fanout(c, { type: 'message', message: record, conversation: conversationView(c, null) }, user.id);
      record.deliveredTo = delivered;
      ws.send(JSON.stringify({ type: 'sent', message: record, delivered: delivered > 0 }));
      // push to members whose app is not on screen
      for (const m of c.members) {
        if (m === user.id) continue;
        const set = sockets.get(m) || new Set();
        const visible = [...set].some((s) => s.visible);
        if (!visible) {
          // the push service is outside the encrypted conversation: no content, no preview
          pushTo(m, {
            kind: 'message',
            title: c.type === 'group' ? (c.name || 'مجموعة') : user.displayName,
            body: 'رسالة جديدة',
            conversationId: c.id, from: user.id, tag: 'msg-' + c.id,
          });
        }
      }
      return;
    }

    if (t === 'typing') {
      const c = conv(msg.conversationId);
      if (c && c.members.includes(user.id)) fanout(c, { type: 'typing', conversationId: c.id, from: user.id, state: msg.state }, user.id);
      return;
    }

    if (t === 'read') {
      const c = conv(msg.conversationId);
      if (!c || !c.members.includes(user.id)) return;
      let changed = false;
      for (const id of msg.ids || []) {
        const m = db.messages.find((x) => x.id === id && x.conversationId === c.id && x.from !== user.id);
        if (m) { m.readBy = Object.assign(m.readBy || {}, { [user.id]: now() }); changed = true; }
      }
      if (changed) { save(); fanout(c, { type: 'read', conversationId: c.id, by: user.id, ids: msg.ids }, user.id); }
      return;
    }

    /* calls stay 1:1 between two users */
    if (t === 'call-offer') {
      if (!db.users[msg.to]) return;
      if (!rateLimit('call:' + user.id, 20, 10 * 60 * 1000)) {
        ws.send(JSON.stringify({ type: 'error', error: 'محاولات مكالمة كتير. استنى شوية.', code: 'call_rate_limited' }));
        return;
      }
      const card = cardFor(msg.to, user);
      if (REQUIRE_E2EE && !msg.envelope) {
        ws.send(JSON.stringify({ type: 'error', error: 'إشارة المكالمة لازم تكون مشفرة.', code: 'e2ee_required' }));
        return;
      }
      const call = { id: msg.callId || 'call_' + rid(6), from: user.id, to: msg.to, video: !!msg.video, state: 'ringing', startedAt: now(), envelope: msg.envelope || null, card };
      db.calls.push(call); save();
      const online = sendTo(msg.to, { type: 'call-offer', callId: call.id, from: user.id, fromName: user.displayName, card, video: call.video, envelope: msg.envelope || null, sdp: REQUIRE_E2EE ? null : (msg.sdp || null) });
      const set = sockets.get(msg.to) || new Set();
      const anyVisible = [...set].some((s) => s.visible);
      let pushed = 0;
      if (!online || !anyVisible) {
        pushed = (await pushTo(msg.to, {
          kind: 'incoming-call', callId: call.id, from: user.id, fromName: user.displayName, video: call.video,
          title: user.displayName, body: call.video ? 'مكالمة فيديو واردة' : 'مكالمة صوتية واردة', tag: 'call-' + call.id,
        })).sent;
      }
      ws.send(JSON.stringify({ type: 'call-ringing', callId: call.id, pushed, online: online > 0, visible: anyVisible }));
      return;
    }
    if (t === 'call-answer') {
      const call = db.calls.find((c) => c.id === msg.callId);
      if (call) { call.state = 'active'; call.answeredAt = now(); save(); }
      sendTo(msg.to, { type: 'call-answer', callId: msg.callId, from: user.id, envelope: msg.envelope || null, sdp: REQUIRE_E2EE ? null : (msg.sdp || null) });
      return;
    }
    if (t === 'ice') {
      if (REQUIRE_E2EE && !msg.envelope) { ws.send(JSON.stringify({ type: 'error', error: 'إشارة المكالمة لازم تكون مشفرة.', code: 'e2ee_required' })); return; }
      sendTo(msg.to, { type: 'ice', callId: msg.callId, from: user.id, envelope: msg.envelope || null, candidate: REQUIRE_E2EE ? null : (msg.candidate || null) });
      return;
    }
    if (t === 'call-decline' || t === 'call-busy' || t === 'call-end') {
      const call = db.calls.find((c) => c.id === msg.callId);
      if (call) { call.state = t === 'call-end' ? 'ended' : (t === 'call-busy' ? 'busy' : 'declined'); call.endedAt = now(); save(); }
      sendTo(msg.to, { type: t, callId: msg.callId, from: user.id });
      return;
    }
  });

  ws.on('close', () => {
    const set = sockets.get(user.id);
    if (set) {
      set.delete(ws);
      if (!set.size) {
        sockets.delete(user.id);
        for (const c of Object.values(db.conversations)) if (c.members.includes(user.id)) for (const other of c.members) if (other !== user.id) sendTo(other, { type: 'presence', userId: user.id, online: false });
      }
    }
  });
});

loaded.then(() => server.listen(PORT, HOST, () => console.log(`wisaal server v3 on ${useTls ? 'https' : 'http'}://${HOST}:${PORT}  data=${DATA}  tls=${useTls}`)));
