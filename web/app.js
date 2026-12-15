'use strict';
const BUILD = '20261215c';
/* Wisaal prototype client: phone-number identity, private and group conversations,
   text / voice notes / video, WebRTC calls, web push. */
const $ = (s) => document.querySelector(s);
const el = (t, cls, txt) => { const n = document.createElement(t); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };

const COUNTRIES = [
  { c: '+20', n: 'مصر' }, { c: '+966', n: 'السعودية' }, { c: '+971', n: 'الإمارات' },
  { c: '+965', n: 'الكويت' }, { c: '+974', n: 'قطر' }, { c: '+973', n: 'البحرين' },
  { c: '+968', n: 'عمان' }, { c: '+962', n: 'الأردن' }, { c: '+961', n: 'لبنان' },
  { c: '+964', n: 'العراق' }, { c: '+212', n: 'المغرب' }, { c: '+213', n: 'الجزائر' },
  { c: '+216', n: 'تونس' }, { c: '+218', n: 'ليبيا' }, { c: '+249', n: 'السودان' },
  { c: '+1', n: 'أمريكا/كندا' }, { c: '+44', n: 'بريطانيا' }, { c: '+49', n: 'ألمانيا' },
  { c: '+33', n: 'فرنسا' }, { c: '+90', n: 'تركيا' },
];

const S = {
  token: localStorage.getItem('wisaal.token') || '',
  user: JSON.parse(localStorage.getItem('wisaal.user') || 'null'),
  conversations: [],
  directory: [],
  current: null,
  messages: [],
  ws: null, wsRetry: 0,
  ice: [], call: null, pendingCall: null,
  recorder: null, recStart: 0, recTimer: null,
  authMode: 'login', typingTimer: null, contactTimer: null,
  labels: JSON.parse(localStorage.getItem('wisaal.labels') || '{}'),
  pendingCard: null,
  ringCtx: null, ringTimer: null,
};

function baseUrl() {
  const saved = localStorage.getItem('wisaal.server');
  return (saved || location.origin).replace(/\/$/, '');
}
function mediaUrl(id) { return `${baseUrl()}/api/media/${id}?token=${encodeURIComponent(S.token)}`; }
async function api(path, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (S.token) headers.authorization = 'Bearer ' + S.token;
  const res = await fetch(baseUrl() + path, Object.assign({}, opts, { headers }));
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) { const e = new Error(data.error || ('HTTP ' + res.status)); e.status = res.status; throw e; }
  return data;
}

const apiJson = async (path, opts = {}) => {
  const o = Object.assign({}, opts);
  if (o.body && typeof o.body !== 'string') {
    o.headers = Object.assign({ 'content-type': 'application/json' }, o.headers || {});
    o.body = JSON.stringify(o.body);
  }
  return api(path, o);
};

let toastTimer = null;
function toast(msg, kind) {
  const n = $('#toast');
  n.textContent = msg;
  n.className = 'toast' + (kind === 'err' ? ' err' : '');
  n.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { n.hidden = true; }, kind === 'err' ? 4200 : 2400);
}
const toastErr = (m) => toast(m, 'err');
function updateComposer() {
  const has = $('#text').value.trim().length > 0;
  $('#btnSend').hidden = !has;
  $('#btnMic').hidden = has;
}
function showCtl(id, on) {
  const b = document.getElementById(id);
  if (!b) return;
  b.hidden = !on;
  const wrap = b.closest('.cwrap');
  if (wrap) wrap.hidden = !on;
}
function formatDur(s) { const m = Math.floor(s / 60); const r = Math.round(s % 60); return m + ':' + String(r).padStart(2, '0'); }
function timeShort(ts) { return new Date(ts).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }); }
function localLabel(userId) { return (S.labels && S.labels[userId]) || ''; }
function setLocalLabel(userId, label) {
  if (!userId) return;
  if (label && label.trim()) S.labels[userId] = label.trim(); else delete S.labels[userId];
  localStorage.setItem('wisaal.labels', JSON.stringify(S.labels));
}
function otherOf(c) { return c && c.type === 'direct' ? c.members.find((m) => m.id !== S.user.id) : null; }
function convTitle(c) {
  if (!c) return '—';
  if (c.type === 'direct' && c.departed) return 'حساب محذوف';
  if (c.type === 'group') return c.name || 'مجموعة';
  const o = otherOf(c);
  return o ? o.displayName : 'محادثة';
}
function convSub(c) {
  if (!c) return '';
  if (c.type === 'group') return c.members.length + ' أعضاء';
  const o = otherOf(c);
  return o ? o.phoneDisplay : '';
}

/* ---------------- auth ---------------- */
(function fillCountries() {
  const sel = $('#cc');
  for (const c of COUNTRIES) {
    const o = document.createElement('option');
    o.value = c.c;
    o.textContent = '\u2066' + c.c + '\u2069' + ' ' + c.n;
    sel.append(o);
  }
  sel.value = localStorage.getItem('wisaal.cc') || '+20';
})();
const authErr = (m) => { const n = $('#authErr'); n.textContent = m || ''; n.hidden = !m; };
document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
  S.authMode = tab.dataset.mode;
  $('#nameWrap').hidden = S.authMode !== 'register';
  const iw = $('#inviteWrap'); if (iw) iw.hidden = S.authMode !== 'register';
  $('#authBtn').textContent = S.authMode === 'register' ? 'إنشاء الحساب' : 'دخول';
  authErr('');
}));
$('#serverUrl').value = localStorage.getItem('wisaal.server') || '';

function phoneValue() {
  const cc = $('#cc').value;
  const national = $('#phone').value.replace(/[^\d]/g, '').replace(/^0+/, '');
  return { cc, national, phone: cc + national };
}

$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  authErr('');
  const server = $('#serverUrl').value.trim();
  if (server) localStorage.setItem('wisaal.server', server.replace(/\/$/, '')); else localStorage.removeItem('wisaal.server');
  const { cc, national, phone } = phoneValue();
  localStorage.setItem('wisaal.cc', cc);
  if (national.length < 6) return authErr('رقم الموبايل قصير');
  const body = { phone, password: $('#password').value, displayName: $('#displayName').value.trim() };
  const inviteEl = $('#invite');
  if (S.authMode === 'register' && inviteEl && inviteEl.value.trim()) body.invite = inviteEl.value.trim().toUpperCase();
  $('#authBtn').disabled = true;
  try {
    const out = await api(S.authMode === 'register' ? '/api/register' : '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    S.token = out.token; S.user = out.user;
    localStorage.setItem('wisaal.token', S.token);
    localStorage.setItem('wisaal.user', JSON.stringify(S.user));
    await boot();
  } catch (err) {
    authErr(err.message);
  } finally { $('#authBtn').disabled = false; }
});

/* ---------------- boot ---------------- */
async function boot() {
  if (!S.token) { $('#auth').hidden = false; return; }
  try {
    const me = await api('/api/me');
    S.user = me.user; S.conversations = me.conversations; S.directory = me.directory;
    localStorage.setItem('wisaal.user', JSON.stringify(S.user));
    $('#auth').hidden = true;
    $('#list').hidden = false;
    if (window.matchMedia('(min-width: 900px)').matches && !S.current) $('#chatEmpty').hidden = false;
    $('#meName').textContent = S.user.displayName;
    $('#mePhone').textContent = S.user.phoneDisplay;
    $('#meAvatar').textContent = S.user.displayName.trim().charAt(0);
    $('#meAvatar').style.background = S.user.avatarColor || '';
    $('#srvLabel').textContent = S.user.phoneDisplay;
    renderConversations();
    updateComposer();
    connectWS();
    registerSW();
    bootEncryption();
    if (!S.contactTimer) S.contactTimer = setInterval(refresh, 20000);
  } catch (err) {
    if (err.status === 401) { localStorage.removeItem('wisaal.token'); S.token = ''; $('#auth').hidden = false; }
    else { showNet(true); $('#auth').hidden = false; authErr('مش قادر أوصل للسيرفر: ' + err.message); }
  }
}
async function bootEncryption() {
  try {
    await E2EE.boot({ userId: S.user.id, api: apiJson, token: S.token });
    window.__e2eeReady = true;
    if (S.current) { await decryptList(S.messages, S.current); renderMessages(); }
    renderConversations();
  } catch (e) {
    window.__e2eeError = e.message;
    toastErr('التشفير مش اشتغل: ' + e.message);
  }
}

/* send one encrypted message in the open conversation */
async function sendEncrypted(kind, payload, extra) {
  if (!S.current) return false;
  try {
    const envelope = await E2EE.encryptMessage(S.current, payload);
    const clientId = 'c_' + Math.random().toString(36).slice(2);
    S.sentPlain[clientId] = payload;
    wsSend(Object.assign({ type: 'send', conversationId: S.current.id, kind, envelope, clientId }, extra || {}));
    return true;
  } catch (e) {
    toastErr('الرسالة مبعتتش: ' + e.message);
    return false;
  }
}

/* group members need this sender's key before they can read anything from this phone */
async function shareGroupKeys(conv) {
  if (!conv || conv.type !== 'group') return;
  try {
    await E2EE.ensureGroupKeys(conv, (memberId, envelope) => apiJson('/api/keymsg', { method: 'POST', body: { to: memberId, envelope } }));
  } catch (e) { toastErr('توزيع مفتاح المجموعة مشتغلش: ' + e.message); }
}

S.plainCache = S.plainCache || {};
S.sentPlain = S.sentPlain || {};

S.decryptChain = Promise.resolve();
S.pending = S.pending || {};

/* Decryption is serialized on purpose: two paths can ask for the same message at the same time
   (the conversation preview and the open chat). Running them together would advance the same
   ratchet twice and lose keys. */
function decryptIncoming(msg, conv) {
  if (!msg) return Promise.resolve();
  if (S.plainCache[msg.id]) { msg.plain = S.plainCache[msg.id]; msg.decryptError = null; return Promise.resolve(); }
  if (!msg.enc) return Promise.resolve();
  if (S.pending[msg.id]) return S.pending[msg.id];
  const run = S.decryptChain.then(async () => {
    if (S.plainCache[msg.id]) { msg.plain = S.plainCache[msg.id]; msg.decryptError = null; return; }
    try {
      msg.plain = await E2EE.decryptMessage(msg, conv);
      msg.decryptError = null;
      S.plainCache[msg.id] = msg.plain;
    } catch (e) {
      msg.plain = null;
      msg.decryptError = e.message || 'مش قادر أفك التشفير';
    }
  }).catch(() => {});
  S.decryptChain = run;
  S.pending[msg.id] = run;
  run.then(() => { delete S.pending[msg.id]; });
  return run;
}

async function decryptList(list, conv) {
  for (const m of list) if (m.enc) await decryptIncoming(m, conv);
  return list;
}

async function handleIncoming(msg) {
  const conv = (S.current && S.current.id === msg.conversationId) ? S.current : S.conversations.find((x) => x.id === msg.conversationId);
  if (conv) await decryptIncoming(msg, conv);
  if (msg.kind === 'key') return;                       // key material, not a chat message
  if (S.current && S.current.id === msg.conversationId) {
    S.messages.push(msg); renderMessages(); markRead([msg.id]);
  } else bumpConversation(msg);
}

async function refresh() {
  if (!S.token) return;
  try {
    const me = await api('/api/me');
    S.conversations = me.conversations; S.directory = me.directory;
    if (!$('#list').hidden) renderConversations();
    if (S.current) {
      const c = S.conversations.find((x) => x.id === S.current.id);
      if (c) { S.current = c; $('#chatSub').textContent = convSub(c); $('#chatSub').dir = c.type === 'direct' ? 'ltr' : ''; }
    }
  } catch {}
}
function showNet(on) { $('#net').hidden = !on; }
document.addEventListener('visibilitychange', () => {
  if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'visibility', state: document.visibilityState }));
  if (document.visibilityState === 'visible') refresh();
});

/* ---------------- websocket ---------------- */
function connectWS() {
  const ws = new WebSocket(baseUrl().replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(S.token));
  S.ws = ws;
  ws.onopen = () => { S.wsRetry = 0; showNet(false); ws.send(JSON.stringify({ type: 'visibility', state: document.visibilityState })); };
  ws.onclose = () => {
    if (S.ws !== ws) return;
    showNet(true);
    S.wsRetry = Math.min(S.wsRetry + 1, 8);
    setTimeout(() => { if (S.token) connectWS(); }, Math.min(1000 * S.wsRetry, 8000));
  };
  ws.onerror = () => {};
  ws.onmessage = (ev) => { try { handleWS(JSON.parse(ev.data)); } catch (e) { console.error(e); } };
}
function wsSend(obj) { if (S.ws && S.ws.readyState === 1) { S.ws.send(JSON.stringify(obj)); return true; } showNet(true); return false; }

function handleWS(m) {
  switch (m.type) {
    case 'message': {
      handleIncoming(m.message);
      break;
    }
    case 'sent': {
      const msg = m.message;
      if (S.sentPlain[msg.clientId]) { msg.plain = S.sentPlain[msg.clientId]; S.plainCache[msg.id] = msg.plain; }
      const idx = S.messages.findIndex((x) => x.clientId && x.clientId === msg.clientId);
      if (idx >= 0) S.messages[idx] = msg; else if (S.current && S.current.id === msg.conversationId) S.messages.push(msg);
      renderMessages();
      break;
    }
    case 'keymsg': {
      applyIncomingKey(m.from, m.envelope, m.id);
      break;
    }
    case 'read': {
      for (const id of m.ids || []) { const msg = S.messages.find((x) => x.id === id); if (msg) msg.readBy = Object.assign(msg.readBy || {}, { [m.by]: Date.now() }); }
      renderMessages();
      break;
    }
    case 'presence': {
      const c = S.conversations.find((x) => x.type === 'direct' && x.members.some((u) => u.id === m.userId));
      if (c) { c.online = m.online; if (S.current && S.current.id === c.id) { S.current.online = m.online; } }
      renderConversations();
      break;
    }
    case 'typing': {
      if (!S.current || S.current.id !== m.conversationId) break;
      const who = S.current.members.find((u) => u.id === m.from);
      $('#typingWho').textContent = (S.current.type === 'group' && who ? who.displayName + ' ' : '') + 'بيكتب…';
      $('#typing').hidden = m.state !== 'typing';
      clearTimeout(S.typingTimer);
      S.typingTimer = setTimeout(() => { $('#typing').hidden = true; }, 4000);
      break;
    }
    case 'conversation-new': case 'conversation-update': refresh(); break;
    case 'error': if (m.error) toastErr(m.error); break;
    case 'call-ringing': if (S.call && S.call.id === m.callId) setCallState(m.online ? 'بيرن عنده…' : 'بعته إشعار، مستني يفتح'); break;
    case 'call-offer': onIncomingCall(m); break;
    case 'call-answer': onCallAnswer(m); break;
    case 'ice': onRemoteIce(m); break;
    case 'call-decline': endCall('الطرف التاني رفض', true); break;
    case 'call-busy': endCall('الطرف التاني مشغول', true); break;
    case 'call-end': endCall('المكالمة انتهت', true); break;
  }
}
async function applyIncomingKey(fromUserId, envelope, id) {
  try {
    await E2EE.applyKeyMessage(fromUserId, envelope);
    if (id) apiJson('/api/keymsg/ack', { method: 'POST', body: { ids: [id] } }).catch(() => {});
    if (S.current) {
      await decryptList(S.messages, S.current);
      renderMessages();
    }
  } catch (e) { /* a stale key message must not break the app */ }
}

function bumpConversation(msg) {
  const c = S.conversations.find((x) => x.id === msg.conversationId);
  if (!c) return refresh();
  c.last = msg; c.unread = (c.unread || 0) + 1;
  S.conversations.sort((a, b) => (b.last ? b.last.ts : b.createdAt) - (a.last ? a.last.ts : a.createdAt));
  renderConversations();
}

/* ---------------- conversations list ---------------- */
function preview(m) {
  if (!m) return 'ابدأ الكلام';
  if (m.kind === 'voice') return '🎤 رسالة صوتية';
  if (m.kind === 'video') return '🎬 فيديو';
  if (m.kind === 'image') return '🖼 صورة';
  if (m.plain && typeof m.plain.body === 'string') return m.plain.body;
  if (m.decryptError) return '🔒 رسالة مش مقروءة';
  return m.body || '🔒 رسالة مشفرة';
}
function renderConversations() {
  const box = $('#contacts');
  box.textContent = '';
  $('#noContacts').hidden = S.conversations.length > 0;
  const online = S.conversations.filter((c) => c.online).length;
  $('#onlineCount').textContent = S.conversations.length ? online + ' متصل' : '';
  for (const c of S.conversations) {
    if (c.last && c.last.enc && !c.last.plain && !S.plainCache[c.last.id]) {
      decryptIncoming(c.last, c).then(() => { if (!S.rendering) { S.rendering = true; setTimeout(() => { S.rendering = false; renderConversations(); }, 30); } });
    }
    const row = el('div', 'contact');
    row.dataset.id = c.id;
    const title = convTitle(c);
    const av = el('div', 'avatar', c.type === 'group' ? '👥' : title.trim().charAt(0));
    if (c.type === 'group') { av.style.background = 'linear-gradient(135deg,#22D3EE,#7C5CFF)'; av.style.fontSize = '18px'; }
    else { const o = otherOf(c); av.style.background = (o && o.avatarColor) || ''; }
    const body = el('div', 'cbody');
    const r1 = el('div', 'crow');
    const nm = el('div', 'cname');
    if (c.type === 'direct') nm.append(el('span', 'dot' + (c.online ? '' : ' off')));
    else nm.append(el('span', 'dot grp'));
    nm.append(document.createTextNode(title));
    if (c.unread) nm.append(el('span', 'badge', String(c.unread)));
    r1.append(nm, el('div', 'ctime', c.last ? timeShort(c.last.ts) : ''));
    const lastSender = c.last && c.last.from !== S.user.id && c.type === 'group'
      ? ((c.members.find((u) => u.id === c.last.from) || {}).displayName || '') + ': ' : '';
    const r2 = el('div', 'cprev', (c.last && c.last.from === S.user.id ? 'إنت: ' : lastSender) + preview(c.last));
    body.append(r1, r2);
    const sub = el('div', 'cphone', convSub(c));
    if (c.type === 'direct') sub.dir = 'ltr';
    body.append(sub);
    row.append(av, body);
    row.addEventListener('click', () => openConversation(c.id));
    box.append(row);
  }
}

/* ---------------- chat ---------------- */
async function openConversation(id) {
  const c = S.conversations.find((x) => x.id === id);
  if (!c) return;
  S.current = c;
  c.unread = 0;
  const wide = window.matchMedia('(min-width: 900px)').matches;
  if (!wide) $('#list').hidden = true;
  $('#chatEmpty').hidden = true;
  $('#chat').hidden = false;
  const o = otherOf(c);
  const label = o ? localLabel(o.id) : '';
  const badge = $('#btnE2EE');
  if (badge) badge.hidden = c.type !== 'direct';
  $('#chatName').textContent = label || convTitle(c);
  $('#chatSub').textContent = (label && o) ? ('الاسم في التطبيق: ' + o.displayName + ' · ' + o.phoneDisplay) : convSub(c);
  $('#chatSub').dir = (label && o) ? '' : (c.type === 'direct' ? 'ltr' : '');
  const direct = c.type === 'direct';
  showCtl('btnCallAudio', direct); showCtl('btnCallVideo', direct);
  $('#messages').textContent = '';
  try {
    const out = await api('/api/conversations/' + encodeURIComponent(id) + '/messages');
    S.messages = out.messages;
    if (window.__e2eeReady) await decryptList(S.messages, S.current);
    shareGroupKeys(S.current);
    if (out.conversation) { S.current = Object.assign(c, out.conversation); }
    renderMessages();
    const unread = S.messages.filter((m) => m.from !== S.user.id && !(m.readBy && m.readBy[S.user.id])).map((m) => m.id);
    if (unread.length) markRead(unread);
  } catch (e) { toastErr(e.message); }
  renderConversations();
}
function markRead(ids) {
  if (!S.current || !ids.length) return;
  wsSend({ type: 'read', conversationId: S.current.id, ids });
  for (const id of ids) { const m = S.messages.find((x) => x.id === id); if (m) m.readBy = Object.assign(m.readBy || {}, { [S.user.id]: Date.now() }); }
}
function renderMessages() {
  const box = $('#messages');
  box.textContent = '';
  const c = S.current;
  if (!c) return;
  const others = c.memberIds.filter((id) => id !== S.user.id);
  for (const m of S.messages) {
    const out = m.from === S.user.id;
    const d = el('div', 'msg' + (out ? ' out' : ''));
    if (c.type === 'group' && !out) {
      const who = c.members.find((u) => u.id === m.from);
      d.append(el('div', 'sender', who ? who.displayName : 'عضو'));
    }
    if (m.kind === 'key') continue;
    const plain = m.plain || {};
    const locked = m.decryptError ? '🔒 ' + m.decryptError : '🔒 رسالة مشفرة';
    if (m.kind === 'text' || !m.kind) d.append(document.createTextNode(plain.body != null ? plain.body : locked));
    const media = plain.media || null;
    if (m.kind === 'voice') {
      d.classList.add('voice');
      const play = el('button', 'play', '▶');
      const wave = el('div', 'wave');
      for (let i = 0; i < 22; i++) { const bar = el('i'); bar.style.height = (6 + Math.abs(Math.sin(i * 1.7)) * 16).toFixed(0) + 'px'; wave.append(bar); }
      const audio = new Audio();
      let loaded = false;
      play.addEventListener('click', async () => {
        if (!media) return toastErr('مفتاح الرسالة مش موجود على الجهاز ده');
        try {
          if (!loaded) { audio.src = await E2EE.mediaBlobUrl(media.id, media.key, media.header, media.mime); loaded = true; }
          if (audio.paused) { await audio.play(); play.textContent = '❚❚'; } else { audio.pause(); play.textContent = '▶'; }
        } catch (e) { toastErr('الفويس مش اشتغل: ' + e.message); }
      });
      audio.addEventListener('ended', () => { play.textContent = '▶'; });
      d.append(play, wave, el('span', 'dur', m.duration ? formatDur(m.duration) : ''));
      if (!media) d.append(el('span', 'dur', '🔒'));
    }
    if (m.kind === 'video') {
      const v = el('video'); v.controls = true; v.preload = 'metadata'; d.append(v);
      if (media) E2EE.mediaBlobUrl(media.id, media.key, media.header, media.mime).then((u) => { v.src = u; }).catch(() => d.append(document.createTextNode(locked)));
      else d.append(document.createTextNode(locked));
    }
    if (m.kind === 'image') {
      const i = el('img'); i.alt = 'صورة'; d.append(i);
      if (media) E2EE.mediaBlobUrl(media.id, media.key, media.header, media.mime).then((u) => { i.src = u; }).catch(() => d.append(document.createTextNode(locked)));
      else d.append(document.createTextNode(locked));
    }
    const meta = el('div', 'meta');
    meta.append(el('span', '', timeShort(m.ts)));
    if (out) {
      const readAll = others.length > 0 && others.every((id) => m.readBy && m.readBy[id]);
      const delivered = m.deliveredTo > 0 || (m.readBy && Object.keys(m.readBy).length > 0);
      const t = el('span', 'tick' + (readAll ? ' read' : ''), readAll ? '✓✓' : delivered ? '✓✓' : '✓');
      meta.append(t);
    }
    d.append(meta);
    box.append(d);
  }
  box.scrollTop = box.scrollHeight;
}
$('#chatName').addEventListener('click', () => {
  const o = S.current && otherOf(S.current);
  if (!o) return;
  const current = localLabel(o.id) || '';
  const v = window.prompt('اسم تحفظه إنت على جهازك للرقم ده (مش بيتبعت للسيرفر):', current);
  if (v === null) return;
  setLocalLabel(o.id, v);
  $('#chatName').textContent = localLabel(o.id) || convTitle(S.current);
  $('#chatSub').textContent = localLabel(o.id)
    ? ('الاسم في التطبيق: ' + o.displayName + ' · ' + o.phoneDisplay)
    : convSub(S.current);
  toast(localLabel(o.id) ? 'اتحفظ الاسم على جهازك' : 'اتشال الاسم المحفوظ');
});

$('#btnBack').addEventListener('click', () => {
  S.current = null; $('#chat').hidden = true; $('#list').hidden = false;
  if (window.matchMedia('(min-width: 900px)').matches) $('#chatEmpty').hidden = false;
  $('#text').value = ''; updateComposer(); renderConversations(); refresh();
});

/* keep the two-pane desktop layout and the phone layout consistent when the window resizes */
const wideQuery = window.matchMedia('(min-width: 900px)');
function applyLayout() {
  const wide = wideQuery.matches;
  $('#list').hidden = wide ? false : !!S.current;
  $('#chatEmpty').hidden = wide ? !!S.current : true;
  if (S.current) $('#chat').hidden = false;
}
if (wideQuery.addEventListener) wideQuery.addEventListener('change', applyLayout);

/* ---------------- send ---------------- */
$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#text').value.trim();
  if (!text || !S.current) return;
  sendEncrypted('text', { body: text });
  $('#text').value = '';
  updateComposer();
});
$('#text').addEventListener('input', () => {
  updateComposer();
  if (!S.current) return;
  wsSend({ type: 'typing', conversationId: S.current.id, state: $('#text').value ? 'typing' : 'idle' });
});

async function encryptForUpload(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return E2EE.encryptMediaBytes(bytes);
}

async function uploadBlob(blob, kind, name, duration) {
  const res = await fetch(baseUrl() + '/api/upload', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + S.token, 'content-type': 'application/octet-stream',
      'x-kind': kind, 'x-mime': blob.type || 'application/octet-stream',
      'x-name': name || 'file', 'x-duration': String(duration || 0), 'x-encrypted': '1',
    },
    body: blob,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'upload failed');
  return data.media;
}

const mic = $('#btnMic');
let recChunks = [];
function startRec(e) {
  e.preventDefault();
  if (!S.current || S.recorder) return;
  navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
    const mr = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '' });
    recChunks = [];
    mr.ondataavailable = (ev) => { if (ev.data.size) recChunks.push(ev.data); };
    mr.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const dur = (Date.now() - S.recStart) / 1000;
      mic.classList.remove('rec');
      $('#recHint').hidden = true;
      clearInterval(S.recTimer);
      if (dur < 0.6) return;
      const blob = new Blob(recChunks, { type: mr.mimeType || 'audio/webm' });
      try {
        const wrapped = await encryptForUpload(blob);
        const up = await uploadBlob(new Blob([wrapped.data], { type: 'application/octet-stream' }), 'voice', 'voice.webm', dur);
        await sendEncrypted('voice', { body: '', media: { id: up.id, key: wrapped.key, header: wrapped.header, mime: mr.mimeType || 'audio/webm' } },
          { mediaId: up.id, mediaMime: 'application/octet-stream', duration: Math.round(dur * 10) / 10 });
      } catch (err) { toastErr('الفويس مجاش: ' + err.message); }
    };
    S.recorder = mr;
    S.recStart = Date.now();
    mr.start();
    mic.classList.add('rec');
    $('#recHint').hidden = false;
    S.recTimer = setInterval(() => { $('#recTime').textContent = formatDur((Date.now() - S.recStart) / 1000); }, 200);
  }).catch((err) => toastErr('محتاج إذن المايك: ' + err.message));
}
function stopRec(e) {
  e.preventDefault();
  mic.classList.remove('rec');
  $('#recHint').hidden = true;
  clearInterval(S.recTimer);
  if (S.recorder && S.recorder.state === 'recording') S.recorder.stop();
  S.recorder = null;
}
mic.addEventListener('pointerdown', startRec);
mic.addEventListener('pointerup', stopRec);
mic.addEventListener('pointercancel', stopRec);

$('#btnAttach').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f || !S.current) return;
  const kind = f.type.startsWith('video') ? 'video' : 'image';
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const wrapped = E2EE.state.ready ? await E2EE.encryptMediaBytes(bytes) : null;
    const body = wrapped ? new Blob([wrapped.data], { type: 'application/octet-stream' }) : f;
    const up = await uploadBlob(body, kind, f.name, 0);
    if (!wrapped) throw new Error('التشفير مش جاهز');
    await sendEncrypted(kind, { body: '', media: { id: up.id, key: wrapped.key, header: wrapped.header, mime: f.type } },
      { mediaId: up.id, mediaMime: 'application/octet-stream' });
  } catch (err) { toastErr('الملف مجاش: ' + err.message); }
});

/* ---------------- new chat / new group ---------------- */
function renderPickList(box, multi) {
  box.textContent = '';
  if (!S.directory.length) { box.append(el('p', 'sheet-note', 'مفيش مستخدمين تانيين على السيرفر لسه.')); return; }
  for (const u of S.directory) {
    const row = el('label', 'pick');
    const cb = document.createElement('input');
    cb.type = multi ? 'checkbox' : 'radio';
    cb.name = 'pick';
    cb.value = u.id;
    cb.className = 'pickbox';
    const av = el('div', 'avatar sm', u.displayName.trim().charAt(0));
    av.style.background = u.avatarColor || '';
    const txt = el('div', 'picktext');
    const pp = el('div', 'pickphone', u.phoneDisplay);
    pp.dir = 'ltr';
    txt.append(el('div', 'pickname', u.displayName), pp);
    row.append(cb, av, txt);
    row.dataset.id = u.id;
    if (!multi) row.addEventListener('click', () => startDirect(u.id));
    box.append(row);
  }
}
$('#btnNewChat').addEventListener('click', async () => {
  $('#newChatSheet').hidden = false;
  const ph = $('#newChatPhone'); if (ph) ph.value = '';
  const h = $('#newChatHint'); if (h) { h.hidden = true; h.textContent = ''; }
  const ib = $('#newChatInviteBox'); if (ib) ib.hidden = true;
  renderPickList($('#directoryList'), false);
  await refresh();
  renderPickList($('#directoryList'), false);
});
$('#btnStartChat').addEventListener('click', startChatByNumber);
$('#newChatPhone').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); startChatByNumber(); } });
$('#btnCloseNewChat').addEventListener('click', () => { $('#newChatSheet').hidden = true; });
$('#btnNewGroup').addEventListener('click', async () => {
  $('#groupName').value = '';
  $('#newGroupSheet').hidden = false;
  renderPickList($('#groupMembers'), true);
  await refresh();
  renderPickList($('#groupMembers'), true);
});
$('#btnCloseNewGroup').addEventListener('click', () => { $('#newGroupSheet').hidden = true; });

async function startDirect(userId) {
  try {
    const out = await api('/api/conversations/direct', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) });
    $('#newChatSheet').hidden = true;
    await refresh();
    const c = S.conversations.find((x) => x.id === out.conversation.id) || out.conversation;
    if (!S.conversations.some((x) => x.id === c.id)) S.conversations.unshift(c);
    await openConversation(c.id);
  } catch (e) { toastErr(e.message); }
}
$('#btnCreateGroup').addEventListener('click', async () => {
  const name = $('#groupName').value.trim();
  const memberIds = [...document.querySelectorAll('#groupMembers .pickbox:checked')].map((c) => c.value);
  if (name.length < 2) return toastErr('اكتب اسم للمجموعة');
  if (!memberIds.length) return toastErr('اختار عضو واحد على الأقل');
  try {
    const out = await api('/api/conversations/group', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, memberIds }) });
    $('#newGroupSheet').hidden = true;
    await refresh();
    if (!S.conversations.some((x) => x.id === out.conversation.id)) S.conversations.unshift(out.conversation);
    await openConversation(out.conversation.id);
  } catch (e) { toastErr(e.message); }
});

/* ---------------- calls (direct conversations only) ---------------- */
const callEl = $('#callOverlay');
function showCall(on) { callEl.hidden = !on; }
function setCallState(t) { $('#callState').textContent = t; }

function ringStart() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    S.ringCtx = ctx;
    const play = () => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = 480; g.gain.value = 0.12;
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.9);
    };
    play();
    S.ringTimer = setInterval(play, 2000);
    if (navigator.vibrate) navigator.vibrate([700, 500, 700, 500]);
  } catch (e) { console.warn('ring failed', e); }
}
function ringStop() {
  clearInterval(S.ringTimer); S.ringTimer = null;
  if (S.ringCtx) { try { S.ringCtx.close(); } catch {} S.ringCtx = null; }
  if (navigator.vibrate) navigator.vibrate(0);
}
async function newPC() {
  const { iceServers } = await api('/api/ice');
  const pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = async (e) => {
    if (!e.candidate || !S.call) return;
    try {
      const env = await E2EE.encryptSignal(S.call.peerId, { candidate: e.candidate });
      wsSend({ type: 'ice', to: S.call.peerId, callId: S.call.id, envelope: env });
    } catch (err) { /* a lost candidate only costs time */ }
  };
  pc.ontrack = (e) => { const v = $('#remoteVideo'); v.srcObject = e.streams[0]; v.hidden = !(S.call && S.call.video); v.play().catch(() => {}); };
  pc.onconnectionstatechange = () => {
    if (!S.call) return;
    if (pc.connectionState === 'connected') {
      setCallState('متصل');
      startCallTimer();
      showCtl('btnMute', true);
      const rp = $('#callRipple'); if (rp) rp.style.display = 'none';
      showCallCode();
    }
    if (pc.connectionState === 'failed') setCallState('الاتصال ضاع');
  };
  return pc;
}
function showCallCode() {
  try {
    const local = E2EE.fingerprintFromSdp(S.call && S.call.pc && S.call.pc.localDescription && S.call.pc.localDescription.sdp);
    const remote = S.call && S.call.remoteFingerprint;
    if (!local || !remote) return;
    const code = E2EE.callCode(local, remote);
    S.call.code = code;
    const elx = $('#callCode');
    if (elx) { elx.textContent = 'كود التحقق ' + code.slice(0, 3) + ' ' + code.slice(3); elx.hidden = false; }
  } catch (e) { /* the code is a check, not a dependency */ }
}

function startCallTimer() {
  if (S.call.timer) return;
  const t0 = Date.now();
  S.call.timer = setInterval(() => setCallState(formatDur((Date.now() - t0) / 1000)), 500);
}
async function startCall(video) {
  if (!S.current || S.current.type !== 'direct') return toastErr('المكالمات في المحادثات الفردية بس دلوقتي');
  const peer = otherOf(S.current);
  if (!peer) return;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: !!video });
  const pc = await newPC();
  stream.getTracks().forEach((t) => pc.addTrack(t, stream));
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  S.call = { id: 'call_' + Math.random().toString(36).slice(2, 8), peerId: peer.id, video: !!video, pc, stream, direction: 'out' };
  if (video) { const lv = $('#localVideo'); lv.srcObject = stream; lv.hidden = false; }
  $('#callName').textContent = peer.displayName;
  $('#callAvatar').textContent = peer.displayName.trim().charAt(0);
  setCallState('بيرن…');
  showCtl('btnAccept', false); showCtl('btnDecline', true); showCtl('btnHangup', false); showCtl('btnMute', false);
  showCtl('btnCam', !!video); $('#btnCam').classList.add('on');
  showCall(true);
  const offerEnv = await E2EE.encryptSignal(peer.id, { sdp: pc.localDescription, video: !!video });
  wsSend({ type: 'call-offer', to: peer.id, callId: S.call.id, video: !!video, envelope: offerEnv });
}
function renderCallerCard(m) {
  const card = m.card || {};
  const appName = card.displayName || m.fromName || '';
  const label = localLabel(m.from);
  const shown = label || appName || 'متصل';
  $('#callName').textContent = shown;
  $('#callAvatar').textContent = shown.trim().charAt(0);
  const appEl = $('#callAppName');
  if (label && appName && label !== appName) { appEl.textContent = 'الاسم في التطبيق: ' + appName; appEl.hidden = false; }
  else if (!label) { appEl.textContent = appName ? 'الاسم اللي اختاره في التطبيق' : ''; appEl.hidden = !appName; }
  else appEl.hidden = true;
  const ph = $('#callPhone');
  ph.textContent = card.phoneDisplay || '';
  ph.hidden = !card.phoneDisplay;
  S.pendingCard = card;
  const info = $('#btnCallerInfo');
  info.hidden = !(card.linksShared && card.links && Object.keys(card.links).length);
}

async function onIncomingCall(m) {
  if (S.call) { wsSend({ type: 'call-busy', to: m.from, callId: m.callId }); return; }
  try {
    const sig = await E2EE.decryptSignal(m.from, m.envelope);
    m.sdp = sig.sdp;
    m.remoteFingerprint = E2EE.fingerprintFromSdp(sig.sdp && sig.sdp.sdp);
  } catch (e) {
    toastErr('إشارة المكالمة مش سليمة: ' + e.message);
    return;
  }
  S.pendingCall = m;
  renderCallerCard(m);
  setCallState(m.video ? 'مكالمة فيديو واردة' : 'مكالمة صوتية واردة');
  showCtl('btnAccept', true); showCtl('btnDecline', true); showCtl('btnHangup', false); showCtl('btnCam', false); showCtl('btnMute', false);
  showCall(true);
  ringStart();
  setTimeout(() => { if (S.pendingCall && !S.call) { wsSend({ type: 'call-end', to: m.from, callId: m.callId }); closeCallUI(); } }, 45000);
}
async function acceptCall() {
  const m = S.pendingCall;
  if (!m) return;
  ringStop();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: !!m.video });
  const pc = await newPC();
  stream.getTracks().forEach((t) => pc.addTrack(t, stream));
  await pc.setRemoteDescription(new RTCSessionDescription(m.sdp));
  for (const c of S.ice.splice(0)) { try { await pc.addIceCandidate(c); } catch {} }
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  S.call = { id: m.callId, peerId: m.from, video: !!m.video, pc, stream, direction: 'in' };
  S.pendingCall = null;
  if (m.video) { const lv = $('#localVideo'); lv.srcObject = stream; lv.hidden = false; showCtl('btnCam', true); $('#btnCam').classList.add('on'); }
  const answerEnv = await E2EE.encryptSignal(m.from, { sdp: pc.localDescription });
  wsSend({ type: 'call-answer', to: m.from, callId: m.callId, envelope: answerEnv });
  setCallState('جاري الاتصال…');
  showCtl('btnAccept', false); showCtl('btnDecline', false); showCtl('btnHangup', true);
}
async function onCallAnswer(m) {
  if (!S.call || S.call.id !== m.callId) return;
  const sig = await E2EE.decryptSignal(S.call.peerId, m.envelope);
  S.call.remoteFingerprint = E2EE.fingerprintFromSdp(sig.sdp && sig.sdp.sdp);
  await S.call.pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
  for (const c of S.ice.splice(0)) { try { await S.call.pc.addIceCandidate(c); } catch {} }
  setCallState('جاري الاتصال…');
  showCtl('btnDecline', false); showCtl('btnHangup', true);
}
async function onRemoteIce(m) {
  let candidate = m.candidate;
  try { const sig = await E2EE.decryptSignal(m.from, m.envelope); candidate = sig.candidate; } catch (e) { return; }
  if (!S.call || S.call.id !== m.callId) { S.ice.push(candidate); return; }
  try { await S.call.pc.addIceCandidate(candidate); } catch { S.ice.push(candidate); }
}
function endCall(msg, remote) {
  if (S.call) {
    if (!remote) wsSend({ type: 'call-end', to: S.call.peerId, callId: S.call.id });
    if (S.call.timer) clearInterval(S.call.timer);
    if (S.call.pc) { try { S.call.pc.close(); } catch {} }
    if (S.call.stream) S.call.stream.getTracks().forEach((t) => t.stop());
  }
  if (!remote && S.pendingCall) wsSend({ type: 'call-end', to: S.pendingCall.from, callId: S.pendingCall.callId });
  S.call = null; S.pendingCall = null; S.ice = [];
  closeCallUI();
  if (msg) toast(msg);
}
function closeCallUI() {
  ringStop();
  const rp = $('#callRipple'); if (rp) rp.style.display = '';
  showCall(false);
  $('#remoteVideo').srcObject = null; $('#remoteVideo').hidden = true;
  $('#localVideo').srcObject = null; $('#localVideo').hidden = true;
  showCtl('btnAccept', false); showCtl('btnDecline', false); showCtl('btnHangup', false); showCtl('btnCam', false); showCtl('btnMute', false);
}
$('#btnCallAudio').addEventListener('click', () => startCall(false).catch((e) => toastErr('المكالمة مشتغلتش: ' + e.message)));
$('#btnCallVideo').addEventListener('click', () => startCall(true).catch((e) => toastErr('المكالمة مشتغلتش: ' + e.message)));
$('#btnAccept').addEventListener('click', () => acceptCall().catch((e) => toastErr(e.message)));
$('#btnDecline').addEventListener('click', () => {
  if (S.pendingCall) wsSend({ type: 'call-decline', to: S.pendingCall.from, callId: S.pendingCall.callId });
  endCall(null, false);
});
$('#btnHangup').addEventListener('click', () => endCall(null, false));
$('#btnMute').addEventListener('click', (e) => {
  if (!S.call || !S.call.stream) return;
  const t = S.call.stream.getAudioTracks()[0];
  if (!t) return;
  t.enabled = !t.enabled;
  e.currentTarget.classList.toggle('on', !t.enabled);
});
$('#btnCam').addEventListener('click', (e) => {
  if (!S.call || !S.call.stream) return;
  const t = S.call.stream.getVideoTracks()[0];
  if (!t) return;
  t.enabled = !t.enabled;
  e.currentTarget.classList.toggle('on', t.enabled);
});

/* ---------------- caller card ---------------- */
const CARD_LABELS = { facebook: 'فيسبوك', whatsapp: 'واتساب', email: 'إيميل' };
function showCard(card, title) {
  const box = $('#cardBody');
  box.textContent = '';
  $('#cardTitle').textContent = title || 'معلومات المتصل';
  const rows = [];
  if (card && card.displayName) rows.push(['الاسم في التطبيق', card.displayName]);
  if (card && card.phoneDisplay) rows.push(['الرقم', card.phoneDisplay]);
  if (card && card.safety) rows.push(['رقم الأمان', card.safety]);
  if (card && card.linksShared && card.links) {
    for (const k of ['facebook', 'whatsapp', 'email']) if (card.links[k]) rows.push([CARD_LABELS[k], card.links[k]]);
  }
  if (!rows.length) box.append(el('p', 'sheet-note', 'مفيش معلومات متشاركة.'));
  for (const [k, v] of rows) {
    const row = el('div', 'cardrow');
    row.append(el('div', 'k', k), el('div', 'v', v));
    box.append(row);
  }
  if (card && card.safety) {
    box.append(el('p', 'sheet-note', 'رقم الأمان بيتحسب من مفتاحك ومفتاح الطرف التاني. قارنه معاه بصوت عالي أو من جهازه: لو الرقمين زي بعض، مفيش حد في النص بيقرا الرسايل. لو مختلف، وقف الكلام.'));
  }
  if (card && !card.linksShared && !card.safety) box.append(el('p', 'sheet-note', 'صاحب الحساب مفيش حاجة شاركها معاك.'));
  $('#cardSheet').hidden = false;
}
$('#btnCallerInfo').addEventListener('click', () => showCard(S.pendingCard, 'معلومات المتصل'));
$('#btnE2EE').addEventListener('click', async () => {
  if (!S.current) return;
  const peer = otherOf(S.current);
  if (!peer) { showCard({ safety: null }, 'التشفير'); return; }
  let sn = null;
  try { sn = await E2EE.safetyNumberFor(peer.id); } catch (e) { sn = null; }
  showCard({ displayName: peer.displayName, phoneDisplay: peer.phoneDisplay, safety: sn }, 'التحقق من التشفير');
});
$('#btnCloseCard').addEventListener('click', () => { $('#cardSheet').hidden = true; });

async function loadProfile() {
  try {
    const out = await api('/api/profile');
    const links = out.profile.links || {};
    $('#pfFacebook').value = links.facebook || '';
    $('#pfWhatsapp').value = links.whatsapp || '';
    $('#pfEmail').value = links.email || '';
    const box = $('#shareList');
    box.textContent = '';
    for (const u of S.directory) {
      const row = el('label', 'pick');
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.className = 'sharebox'; cb.value = u.id;
      cb.checked = (out.profile.shareWith || []).includes(u.id);
      const txt = el('div', 'picktext');
      const pp = el('div', 'pickphone', u.phoneDisplay); pp.dir = 'ltr';
      txt.append(el('div', 'pickname', u.displayName), pp);
      row.append(cb, txt);
      box.append(row);
    }
  } catch (e) { console.warn('profile', e.message); }
}
$('#btnSaveProfile').addEventListener('click', async () => {
  const shareWith = [...document.querySelectorAll('#shareList .sharebox:checked')].map((c) => c.value);
  try {
    const out = await api('/api/profile', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        links: { facebook: $('#pfFacebook').value, whatsapp: $('#pfWhatsapp').value, email: $('#pfEmail').value },
        shareWith,
      }),
    });
    const n = Object.keys(out.profile.links || {}).length;
    toast(n ? 'اتحفظت البطاقة (' + n + ' معلومة)' : 'اتحفظت — مفيش لينكات صالحة');
  } catch (e) { toastErr(e.message); }
});

/* ---------------- push ---------------- */
function urlB64(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try { await navigator.serviceWorker.register('/sw.js'); } catch (e) { console.warn('sw', e); }
}
async function pushState() {
  const el = $('#pushState');
  if (!el) return null;   // the status line may not be on screen; never throw for it
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) { el.textContent = 'المتصفح ده مش بيدعم الإشعارات'; return null; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    const perm = Notification.permission;
    if (sub && perm === 'granted') { el.textContent = 'مفعّل — إشعارات ومكالمات على الجهاز ده'; return sub; }
    el.textContent = perm === 'denied' ? 'مرفوض من إعدادات المتصفح' : 'مش مفعّل على الجهاز ده';
    return null;
  } catch (e) { el.textContent = 'مش قادر أقرأ الحالة'; return null; }
}
async function enablePush() {
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await api('/api/vapid');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('الإشعارات مرفوضة من إعدادات المتصفح');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(publicKey) });
  const out = await api('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub }) });
  pushState();
  return out;
}

/* ---------------- settings ---------------- */
$('#btnSettings').addEventListener('click', () => { $('#settingsSheet').hidden = false; loadProfile(); loadInvites(); pushState(); const b = $('#buildStamp'); if (b) b.textContent = BUILD; });
$('#btnCloseSettings').addEventListener('click', () => { $('#settingsSheet').hidden = true; });
/* ---------------- invite sharing ---------------- */
function inviteText(code) {
  const link = location.origin + '/';
  return 'أهلاً، دي دعوة لتطبيق MJD Up للمحادثات.\n\n'
    + 'افتح اللينك ده من موبايلك: ' + link + '\n'
    + 'واختار «حساب جديد»، وحط كود الدعوة ده: ' + code + '\n\n'
    + 'الكود بيشتغل مرة واحدة بس.';
}
async function copyText(s) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(s); return true; }
  } catch (e) { /* fall through to the textarea path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}
function normalisePhone(raw) {
  let s = String(raw || '').trim().replace(/[\s\-().\u200e\u200f]/g, '');
  if (!s || /[^\d+]/.test(s)) return null;
  if (/^01[0125]\d{8}$/.test(s)) return '20' + s.slice(1);      // Egyptian mobile typed the local way
  if (/^1[0125]\d{8}$/.test(s)) return '20' + s;                // Egyptian mobile without the leading zero
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  else if (s.startsWith('0')) return null;                      // a local number that is not an Egyptian mobile
  if (!/^\d{8,15}$/.test(s)) return null;
  if (/^0+$/.test(s)) return null;
  return s;
}
const badNumberMsg = 'الرقم مش واضح. اكتبه بالشكل ده: 01012345678 أو بمفتاح الدولة: +201012345678';
async function makeInviteAndSend(digits) {
  try {
    const out = await api('/api/invites', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'دعوة واتساب', ttlHours: 72 })
    });
    const code = out.invite.code;
    loadInvites();
    const url = 'https://wa.me/' + digits + '?text=' + encodeURIComponent(inviteText(code));
    window.open(url, '_blank', 'noopener');
    return code;
  } catch (e) {
    toastErr(e.message || 'مش عارف أعمل كود دعوة دلوقتي');
    return null;
  }
}
async function sendInviteWhatsApp() {
  const input = $('#invitePhone');
  const btn = $('#btnInviteSend');
  const digits = normalisePhone(input && input.value);
  if (!digits) { toastErr(badNumberMsg); if (input) input.focus(); return; }
  if (btn) btn.disabled = true;
  try {
    const code = await makeInviteAndSend(digits);
    if (code && input) input.value = '';
  } finally {
    if (btn) btn.disabled = false;
  }
}
async function startChatByNumber() {
  const input = $('#newChatPhone');
  const hint = $('#newChatHint');
  const inviteBox = $('#newChatInviteBox');
  const digits = normalisePhone(input && input.value);
  if (hint) hint.hidden = true;
  if (inviteBox) inviteBox.hidden = true;
  if (!digits) { toastErr(badNumberMsg); if (input) input.focus(); return; }
  const mine = normalisePhone(S.user && S.user.phone);
  if (mine && digits === mine) { toastErr('ده رقمك إنت. اكتب رقم حد تاني.'); if (input) input.focus(); return; }
  await refresh();
  const hit = S.directory.find((u) => normalisePhone(u.phone) === digits);
  if (hit) {
    if (input) input.value = '';
    return startDirect(hit.id);
  }
  const canInvite = !!(S.user && S.user.isAdmin);
  if (hint) {
    hint.hidden = false;
    hint.textContent = canInvite
      ? 'الرقم ده مش مسجل على التطبيق لسه. تحب تبعتهوله دعوة على واتساب؟'
      : 'الرقم ده مش مسجل على التطبيق لسه. التسجيل بدعوة، فاطلب من الأدمن يبعتهاله.';
  }
  if (inviteBox) {
    if (!canInvite) { inviteBox.hidden = true; return; }
    inviteBox.hidden = false;
    const btn = $('#btnInviteFromSheet');
    if (btn) btn.onclick = async () => {
      btn.disabled = true;
      const code = await makeInviteAndSend(digits);
      btn.disabled = false;
      if (code && hint) hint.textContent = 'الكود ' + code + ' اتعمل وواتساب اتفتح. لما يسجّل هيظهر هنا في اللستة.';
    };
  }
}
$('#btnInviteSend').addEventListener('click', sendInviteWhatsApp);
async function shareInvite(code) {
  const text = inviteText(code);
  if (navigator.share) {
    try { await navigator.share({ title: 'دعوة MJD Up', text }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  const ok = await copyText(text);
  if (ok) toast('اتنسخ نص الدعوة، ابعته لأي حد'); else toastErr('مش عارف أنسخ، اكتب الكود بإيدك');
}
async function loadInvites() {
  const block = $('#adminBlock');
  if (!S.user || !S.user.isAdmin) { block.hidden = true; return; }
  block.hidden = false;
  try {
    const out = await api('/api/invites');
    const box = $('#inviteList');
    box.textContent = '';
    if (!out.invites.length) box.append(el('p', 'sheet-note', 'مفيش أكواد لسه.'));
    for (const i of out.invites) {
      const row = el('div', 'cardrow');
      const k = el('div', 'k', (i.label || 'بدون وصف') + (i.used ? ' · اتستخدم' : ' · متاح'));
      const v = el('div', 'v', i.code);
      row.append(k, v);
      const acts = el('div', 'invite-actions');
      if (!i.used) {
        const bShare = el('button', 'small', 'مشاركة');
        bShare.type = 'button';
        bShare.addEventListener('click', () => shareInvite(i.code));
        const bCopy = el('button', 'small ghost', 'نسخ الكود');
        bCopy.type = 'button';
        bCopy.addEventListener('click', async () => {
          const ok = await copyText(i.code);
          if (ok) toast('اتنسخ الكود'); else toastErr('مش عارف أنسخ، اكتب الكود بإيدك');
        });
        acts.append(bShare, bCopy);
      }
      const bDel = el('button', 'small danger', 'حذف');
      bDel.type = 'button';
      bDel.addEventListener('click', async () => {
        if (!confirm('أحذف الكود ' + i.code + '؟')) return;
        try {
          await api('/api/invites/' + encodeURIComponent(i.code), { method: 'DELETE' });
          toast('اتحذف الكود');
          loadInvites();
        } catch (e) { toastErr(e.message || 'مش عارف أحذف الكود'); }
      });
      acts.append(bDel);
      row.append(acts);
      box.append(row);
    }
  } catch (e) { toastErr(e.message); }
}
$('#btnMakeInvite').addEventListener('click', async () => {
  try {
    const out = await api('/api/invites', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'دعوة', ttlHours: 72 }) });
    toast('كود الدعوة: ' + out.invite.code);
    loadInvites();
  } catch (e) { toastErr(e.message); }
});
$('#btnDeleteAccount').addEventListener('click', async () => {
  const scope = 'هيتشال حسابك وبروفايلك، والرسايل اللي كتبتها إنت، والملفات اللي رفعتها.\n\n'
    + 'المحادثات الفردية بتتشال خالص من عند الطرف التاني كمان، '
    + 'وفي المجموعات رسايلك بتتشال من السجل والباقي بيفضل.\n\n'
    + 'مفيش نسخ احتياطية في النسخة دي، فالحذف مش بيرجع.\n\nتكمل؟';
  if (!window.confirm(scope)) return;
  const pw = window.prompt('اكتب كلمة السر لتأكيد الحذف.');
  if (pw === null) return;
  try {
    await api('/api/account/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) });
    localStorage.removeItem('wisaal.token'); localStorage.removeItem('wisaal.user');
    alert('اتحذف الحساب.');
    location.reload();
  } catch (e) { toastErr(e.message); }
});

$('#btnLogout').addEventListener('click', () => { localStorage.removeItem('wisaal.token'); localStorage.removeItem('wisaal.user'); location.reload(); });
$('#btnPush').addEventListener('click', async (e) => {
  // keep a handle: after an await, e.currentTarget is null and writing to it throws
  const btn = e.currentTarget || $('#btnPush');
  if (btn) btn.disabled = true;
  try {
    const out = await enablePush();
    if (btn) btn.textContent = 'مفعّل على الجهاز ده';
    pushState();
    toast('الإشعارات اتفعّلت على الجهاز ده (' + ((out && out.devices) || 1) + ' جهاز)');
  } catch (err) {
    toastErr('الإشعارات: ' + (err && err.message ? err.message : 'مش عارف أفعّلها'));
  } finally {
    if (btn) btn.disabled = false;
  }
});
$('#btnPushTest').addEventListener('click', async () => {
  try {
    const out = await api('/api/push/test', { method: 'POST' });
    if (!out || !out.sent) toastErr('مفيش جهاز مفعّل على الحساب ده. دوس «تفعيل الإشعارات» الأول.');
    else toast('اتبعت ' + out.sent + ' إشعار');
  } catch (err) { toastErr(err && err.message ? err.message : 'مش عارف أبعت الإشعار'); }
});

/* notification deep link: /?call=<id>&from=<uid>&conv=<id>&answer=1&decline=1 */
(async function notificationLaunch() {
  const q = new URLSearchParams(location.search);
  if (!S.token) return;
  const callId = q.get('call');
  const convId = q.get('conv');
  if (!callId && !convId) return;
  try {
    await boot();
    if (convId) await openConversation(convId);
    if (callId) {
      if (q.get('decline')) { try { await endCall('رفضت من الإشعار', true); } catch (e) {} toast('رفضت المكالمة'); }
      else if (q.get('answer')) toast('بفتح المكالمة…');
      else toast('كانت فيه مكالمة واردة، السيرفر بيحاول يوصّلك بيها تاني');
    }
    history.replaceState(null, '', location.pathname);
  } catch (e) { console.warn('launch', e); }
})();

boot();
window.__wisaal = { S, api, startCall, acceptCall, openConversation, boot, refresh, enablePush, endCall, startDirect, setLocalLabel, showCard };
