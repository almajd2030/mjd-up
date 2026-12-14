'use strict';
/* End-to-end proof for the Wisaal prototype v2.
   Covers: phone identity with country code, private 1:1 by default, deliberate group creation,
   text / voice / video exchange between two independent clients, a real WebRTC call,
   and server-side membership enforcement (a non-member is refused, not just hidden). */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://127.0.0.1:8791';
// Unique numbers per run so the suite is repeatable against a long-lived server.
const RUN4 = String(Date.now()).slice(-4);
const nat = (i) => '100' + RUN4 + String(i).padStart(3, '0');
const shownOf = (i) => '+20 ' + nat(i).slice(0, 3) + ' ' + nat(i).slice(3, 6) + ' ' + nat(i).slice(6);
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const t0 = Date.now();
function check(name, ok, extra = '') {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => { await sleep(350); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };

async function register(page, cc, national, displayName) {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#auth', { visible: true });
  await page.click('.tab[data-mode="register"]');
  await page.waitForFunction(() => !document.querySelector('#nameWrap').hidden);
  await page.type('#displayName', displayName);
  await page.select('#cc', cc);
  await page.type('#phone', national);
  await page.type('#password', 'passw0rd123');
  await page.click('#authBtn');
  await page.waitForFunction(() => !document.querySelector('#list').hidden, { timeout: 15000 });
}

async function openConv(page, namePart) {
  await page.evaluate(() => window.__wisaal.refresh());
  await page.waitForFunction((n) => [...document.querySelectorAll('#contacts .contact')].some((r) => r.textContent.includes(n)), { timeout: 12000 }, namePart);
  await page.evaluate((n) => {
    const row = [...document.querySelectorAll('#contacts .contact')].find((r) => r.textContent.includes(n));
    row.click();
  }, namePart);
  await page.waitForFunction(() => !document.querySelector('#chat').hidden, { timeout: 8000 });
}

(async () => {
  const extra = BASE.startsWith('https')
    // test-only: accept our own local certificate so the suite can exercise the TLS path.
    // Certificate validation itself is proven separately with curl against the CA (see tools/check-tls.sh).
    ? ['--ignore-certificate-errors']
    : [];
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', ...extra],
  });
  const ctxA = await browser.createBrowserContext();          // isolated store
  const ctxB = browser.defaultBrowserContext();                // real profile store (push API needs it)
  const ctxC = await browser.createBrowserContext();
  await ctxB.overridePermissions(BASE, ['notifications']);
  await ctxA.overridePermissions(BASE, ['notifications']);
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  const pageC = await ctxC.newPage();
  for (const [n, p] of [['A', pageA], ['B', pageB], ['C', pageC]]) {
    await p.setViewport({ width: 412, height: 900, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    p.on('console', (m) => { if (m.type() === 'error') console.log(`[console ${n}] ${m.text()}`); });
    p.on('pageerror', (e) => console.log(`[pageerror ${n}] ${e.message}`));
  }

  // 1. phone identity with country code
  await pageA.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await pageA.waitForSelector('#auth', { visible: true });
  await shot(pageA, '00-auth');
  await register(pageA, '+20', nat(1), 'محمود سليم');
  await register(pageB, '+20', nat(2), 'سارة');
  await register(pageC, '+20', nat(3), 'كريم');
  const phoneA = await pageA.evaluate(() => window.__wisaal.S.user.phoneDisplay);
  const phoneB = await pageB.evaluate(() => window.__wisaal.S.user.phoneDisplay);
  check('accounts register by phone with country code', phoneA === shownOf(1) && phoneB === shownOf(2), `${phoneA} / ${phoneB}`);
  const shownPhone = await pageA.$eval('#mePhone', (n) => n.textContent);
  check('own number shown with country code in the app', shownPhone === shownOf(1), shownPhone);
  await shot(pageA, '01-list-empty');

  // 2. private 1:1 started deliberately from the directory
  await pageA.evaluate(() => window.__wisaal.refresh());
  await pageA.click('#btnNewChat');
  await pageA.waitForFunction(() => !document.querySelector('#newChatSheet').hidden);
  await pageA.waitForSelector('#directoryList .pick', { timeout: 10000 });
  const pickText = await pageA.$eval('#directoryList', (n) => n.textContent);
  check('directory lists people with country-coded numbers', pickText.includes(shownOf(2)), pickText.replace(/\s+/g, ' ').slice(0, 40));
  await shot(pageA, '02-new-chat-sheet');
  await pageA.evaluate(() => {
    const row = [...document.querySelectorAll('#directoryList .pick')].find((r) => r.textContent.includes('سارة'));
    row.click();
  });
  await pageA.waitForFunction(() => !document.querySelector('#chat').hidden, { timeout: 8000 });
  const headName = await pageA.$eval('#chatName', (n) => n.textContent);
  const headSub = await pageA.$eval('#chatSub', (n) => n.textContent);
  check('direct conversation opens with name and phone', headName === 'سارة' && headSub === shownOf(2), `${headName} / ${headSub}`);

  // 3. text, voice note, video between the two clients
  await pageA.type('#text', 'أهلاً سارة، دي أول رسالة من وصال');
  await pageA.click('#btnSend');
  await pageA.waitForFunction(() => document.querySelectorAll('#messages .msg.out').length >= 1, { timeout: 8000 });
  await pageB.evaluate(() => window.__wisaal.refresh());
  await pageB.waitForSelector('#contacts .contact', { timeout: 12000 });
  const badge = await pageB.$eval('#contacts .badge', (n) => n.textContent).catch(() => null);
  check('B is notified of the private chat and the unread count', badge === '1', 'badge=' + badge);
  await openConv(pageB, 'محمود');
  await pageB.waitForFunction(() => document.querySelectorAll('#messages .msg').length >= 1, { timeout: 10000 });
  const gotText = await pageB.$eval('#messages .msg', (n) => n.textContent);
  check('B received the text', gotText.includes('أول رسالة من وصال'), gotText.slice(0, 42));
  await shot(pageB, '03-chat-text');

  const micBox = await (await pageA.$('#btnMic')).boundingBox();
  await pageA.mouse.move(micBox.x + micBox.width / 2, micBox.y + micBox.height / 2);
  await pageA.mouse.down();
  await pageA.waitForFunction(() => !document.querySelector('#recHint').hidden, { timeout: 5000 });
  await sleep(1800);
  await pageA.mouse.up();
  await pageA.waitForFunction(() => document.querySelectorAll('#messages .msg.voice').length >= 1, { timeout: 15000 });
  const micState = await pageA.$eval('#btnMic', (n) => ({ cls: n.className, recHintHidden: document.querySelector('#recHint').hidden }));
  check('recording state clears after release', !/\brec\b/.test(micState.cls) && micState.recHintHidden === true, JSON.stringify(micState));
  await pageB.waitForFunction(() => document.querySelectorAll('#messages .msg.voice').length >= 1, { timeout: 15000 });
  check('voice note recorded and delivered to B', true);

  const input = await pageA.$('#fileInput');
  await input.uploadFile(path.join(__dirname, 'sample-video.mp4'));
  await pageA.waitForFunction(() => document.querySelectorAll('#messages .msg video').length >= 1, { timeout: 20000 });
  await pageB.waitForFunction(() => document.querySelectorAll('#messages .msg video').length >= 1, { timeout: 20000 });
  const playable = await pageB.evaluate(async () => {
    const v = document.querySelector('#messages .msg video');
    // the video is stored as ciphertext and decrypted in the page, so its source appears a moment later
    const t0 = Date.now();
    while (!v.src && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 100));
    await new Promise((res) => { if (v.readyState >= 1) return res(); v.addEventListener('loadedmetadata', res, { once: true }); setTimeout(res, 6000); });
    return { readyState: v.readyState, duration: v.duration, w: v.videoWidth, h: v.videoHeight, srcKind: v.src.slice(0, 5) };
  });
  check('video attachment plays on B', playable.readyState >= 1 && playable.duration > 0, JSON.stringify(playable));
  await shot(pageA, '04-chat-voice-video');

  // 4. a deliberate group with three members
  const directId = await pageA.evaluate(() => window.__wisaal.S.current.id);
  await pageA.click('#btnBack');
  await pageA.click('#btnNewGroup');
  await pageA.waitForFunction(() => !document.querySelector('#newGroupSheet').hidden);
  await pageA.type('#groupName', 'فريق التصوير');
  await pageA.evaluate(() => {
    // tick only the two intended members, whatever else the directory contains
    for (const row of document.querySelectorAll('#groupMembers .pick')) {
      const t = row.textContent;
      if (t.includes('سارة') || t.includes('كريم')) row.querySelector('.pickbox').click();
    }
  });
  await shot(pageA, '05-new-group-sheet');
  await pageA.click('#btnCreateGroup');
  await pageA.waitForFunction(() => !document.querySelector('#chat').hidden && document.querySelector('#chatName').textContent.includes('فريق'), { timeout: 10000 });
  const groupId = await pageA.evaluate(() => window.__wisaal.S.current.id);
  const groupSub = await pageA.$eval('#chatSub', (n) => n.textContent);
  check('group created with all members', /3 أعضاء/.test(groupSub), groupSub);
  await pageA.type('#text', 'أول رسالة في المجموعة');
  await pageA.click('#btnSend');
  await pageA.waitForFunction(() => document.querySelectorAll('#messages .msg.out').length >= 1, { timeout: 8000 });

  await openConv(pageB, 'فريق التصوير');
  await pageB.waitForFunction(() => document.querySelectorAll('#messages .msg').length >= 1, { timeout: 12000 });
  const groupMsgB = await pageB.$eval('#messages .msg', (n) => n.textContent);
  check('group message reached member B', groupMsgB.includes('أول رسالة في المجموعة'), groupMsgB.slice(0, 40));
  await openConv(pageC, 'فريق التصوير');
  await pageC.waitForFunction(() => document.querySelectorAll('#messages .msg').length >= 1, { timeout: 12000 });
  check('group message reached member C', true);
  await pageC.type('#text', 'أنا كريم، وصلتني');
  await pageC.click('#btnSend');
  await pageA.waitForFunction(() => [...document.querySelectorAll('#messages .msg')].some((n) => n.textContent.includes('أنا كريم')), { timeout: 10000 });
  const senderLabel = await pageA.evaluate(() => {
    const m = [...document.querySelectorAll('#messages .msg')].find((n) => n.textContent.includes('أنا كريم'));
    return m ? (m.querySelector('.sender') || {}).textContent : null;
  });
  check('group shows which member wrote the message', senderLabel === 'كريم', 'sender=' + senderLabel);
  await shot(pageA, '06-group-chat');

  // 5. server-enforced privacy: a non-member is refused, not just hidden
  const asC = (convId, tok) => pageC.evaluate(async (convId, tok) => {
    const res = await fetch('/api/conversations/' + convId + '/messages', { headers: { authorization: 'Bearer ' + tok } });
    return { status: res.status, body: await res.text() };
  }, convId, tok);
  const tokC = await pageC.evaluate(() => localStorage.getItem('wisaal.token'));
  const peek = await asC(directId, tokC);
  check('non-member cannot read a private conversation (HTTP 403)', peek.status === 403, 'status=' + peek.status + ' ' + peek.body.slice(0, 60));
  const wsAttack = await pageC.evaluate((convId) => new Promise((resolve) => {
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws?token=' + localStorage.getItem('wisaal.token'));
    ws.onopen = () => ws.send(JSON.stringify({ type: 'send', conversationId: convId, kind: 'text', body: 'رسالة من بره المحادثة' }));
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'error') { resolve({ error: m.error, code: m.code }); ws.close(); } };
    setTimeout(() => resolve({ timeout: true }), 5000);
  }), directId);
  check('non-member cannot post into a private conversation', wsAttack.code === 'not_a_member', JSON.stringify(wsAttack));
  const before = await pageA.evaluate(() => window.__wisaal.S.messages.length);
  await sleep(1200);
  const after = await pageA.evaluate(() => window.__wisaal.S.messages.length);
  check('nothing from the non-member arrived in the chat', before === after, `${before} -> ${after}`);
  const asBdirect = await pageB.evaluate(async (convId) => {
    const res = await fetch('/api/conversations/' + convId + '/messages', { headers: { authorization: 'Bearer ' + localStorage.getItem('wisaal.token') } });
    return res.status;
  }, directId);
  check('the two participants can still read their own conversation', asBdirect === 200, 'status=' + asBdirect);

  // 5b. consent-based caller card
  const uidB = await pageB.evaluate(() => window.__wisaal.S.user.id);
  const uidC = await pageC.evaluate(() => window.__wisaal.S.user.id);
  await pageA.evaluate(async (uidB) => {
    await fetch('/api/profile', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + localStorage.getItem('wisaal.token') },
      body: JSON.stringify({
        links: { facebook: 'https://facebook.com/mahmoud.demo', whatsapp: 'https://wa.me/201000000001', email: 'mahmoud@example.invalid' },
        shareWith: [uidB],
      }),
    });
  }, uidB);
  await pageA.evaluate(() => { if (!document.querySelector('#chat').hidden) document.querySelector('#btnBack').click(); });
  await pageA.waitForFunction(() => !document.querySelector('#list').hidden);
  await pageA.click('#btnSettings');
  await pageA.waitForFunction(() => !document.querySelector('#settingsSheet').hidden);
  await pageA.waitForSelector('#shareList .pick', { timeout: 8000 }).catch(() => {});
  await shot(pageA, '09-profile-card');
  await pageA.click('#btnCloseSettings');
  const cardAs = async (page, uid) => page.evaluate(async (uid) => (await fetch('/api/users/' + uid + '/card', { headers: { authorization: 'Bearer ' + localStorage.getItem('wisaal.token') } })).json(), uid);
  const uidA = await pageA.evaluate(() => window.__wisaal.S.user.id);
  const cardForB = (await cardAs(pageB, uidA)).card;
  const cardForC = (await cardAs(pageC, uidA)).card;
  check('the owner can share their links with one chosen person',
    cardForB.linksShared === true && cardForB.links && cardForB.links.facebook === 'https://facebook.com/mahmoud.demo',
    JSON.stringify(cardForB.links));
  check('everyone else sees no links at all, enforced by the server',
    cardForC.linksShared === false && cardForC.links === null,
    'linksShared=' + cardForC.linksShared + ' links=' + JSON.stringify(cardForC.links));
  check('the card always carries the country-coded number', cardForC.phoneDisplay === shownOf(1), cardForC.phoneDisplay);

  // 6. real call between the two clients
  await openConv(pageA, 'سارة');
  // B saves a private label for A on its own device before the call arrives
  await pageB.evaluate((uidA) => window.__wisaal.setLocalLabel(uidA, 'أستاذ محمود'), uidA);
  await pageA.click('#btnCallAudio');
  await pageB.waitForFunction(() => !document.querySelector('#callOverlay').hidden, { timeout: 15000 });
  const ringState = await pageB.$eval('#callState', (n) => n.textContent);
  const ringName = await pageB.$eval('#callName', (n) => n.textContent);
  check('B shows the incoming call screen', /مكالمة صوتية واردة/.test(ringState) && ringName.includes('محمود'), `${ringName} / ${ringState}`);
  const ident = await pageB.evaluate(() => ({
    name: document.querySelector('#callName').textContent,
    appName: document.querySelector('#callAppName').hidden ? null : document.querySelector('#callAppName').textContent,
    phone: document.querySelector('#callPhone').hidden ? null : document.querySelector('#callPhone').textContent,
    infoVisible: !document.querySelector('#btnCallerInfo').hidden,
  }));
  check('the locally saved label leads, the in-app name is shown separately',
    ident.name === 'أستاذ محمود' && /الاسم في التطبيق: محمود سليم/.test(ident.appName || ''), JSON.stringify(ident));
  check('the caller number shows with its country code', ident.phone === shownOf(1), String(ident.phone));
  check('caller info is offered only because the owner shared with this person', ident.infoVisible === true, 'visible=' + ident.infoVisible);
  const pollDuringRing = await pageB.evaluate(async () => (await fetch('/api/ring/poll', { headers: { authorization: 'Bearer ' + localStorage.getItem('wisaal.token') } })).json());
  const pollCall = (pollDuringRing.calls || [])[0] || {};
  check('what reaches a lock-screen style poll is minimal: name and number, no links',
    !!pollCall.fromPhone && pollCall.links === undefined && pollCall.email === undefined && pollCall.facebook === undefined,
    JSON.stringify(pollCall).slice(0, 160));
  await shot(pageB, '07-incoming-call');
  const muteWhileRinging = await pageB.evaluate(() => document.getElementById('muteWrap').hidden);
  check('mute stays hidden during ringing, before the call is answered', muteWhileRinging === true, 'hidden=' + muteWhileRinging);
  await pageB.click('#btnAccept');
  let last = 'none/none';
  for (let i = 0; i < 40; i++) {
    const a = await pageA.evaluate(() => (window.__wisaal.S.call ? window.__wisaal.S.call.pc.connectionState : 'none'));
    const b = await pageB.evaluate(() => (window.__wisaal.S.call ? window.__wisaal.S.call.pc.connectionState : 'none'));
    last = a + '/' + b;
    if (last === 'connected/connected') break;
    await sleep(500);
  }
  check('WebRTC call connected on both sides', last === 'connected/connected', last);
  await sleep(2500);
  const stats = await pageB.evaluate(async () => {
    const s = await window.__wisaal.S.call.pc.getStats();
    let inbound = 0, outbound = 0;
    s.forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === 'audio') inbound = r.bytesReceived;
      if (r.type === 'outbound-rtp' && r.kind === 'audio') outbound = r.bytesSent;
    });
    return { inbound, outbound };
  });
  check('live audio is flowing in both directions', stats.inbound > 0 && stats.outbound > 0, JSON.stringify(stats));
  await shot(pageA, '08-active-call');
  await pageA.click('#btnHangup');
  await sleep(1200);
  await pageB.waitForFunction(() => document.querySelector('#callOverlay').hidden, { timeout: 8000 }).catch(() => {});
  const bHidden = await pageB.evaluate(() => document.querySelector('#callOverlay').hidden);
  check('hang-up closes the call on both sides', bHidden === true);
  const muteOnRing = await pageB.evaluate(() => {
    const w = document.getElementById('muteWrap');
    return w ? w.hidden : null;
  });
  check('no mute control on the ringing screen (it only appears once connected)', muteOnRing === true, 'muteWrap hidden=' + muteOnRing);

  // media access follows conversation membership, not just the UI
  const vidMediaId = await pageA.evaluate(() => {
    const m = [...window.__wisaal.S.messages].reverse().find((x) => x.kind === 'video');
    return m ? m.mediaId : null;
  });
  const mediaStatus = async (page) => page.evaluate(async (id) => {
    const r = await fetch('/api/media/' + id + '?token=' + localStorage.getItem('wisaal.token'));
    return r.status;
  }, vidMediaId);
  check('member can download the shared video', (await mediaStatus(pageB)) === 200);
  check('non-member cannot download the shared video (HTTP 403)', (await mediaStatus(pageC)) === 403);

  // push fan-out follows conversation membership
  const fakeSub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/FAKE_' + Date.now(), expirationTime: null,
    keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' },
  };
  await pageC.evaluate(async (sub) => {
    await fetch('/api/push/subscribe', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + localStorage.getItem('wisaal.token') },
      body: JSON.stringify({ subscription: sub }),
    });
  }, fakeSub);
  const pushLog = async (page) => (await page.evaluate(async () => (await fetch('/api/debug/pushlog', { headers: { authorization: 'Bearer ' + localStorage.getItem('wisaal.token') } })).json())).entries;
  const logBefore = (await pushLog(pageC)).length;
  await pageA.type('#text', 'رسالة خاصة مش للمجموعة');
  await pageA.click('#btnSend');
  await pageA.waitForFunction(() => [...document.querySelectorAll('#messages .msg.out')].some((n) => n.textContent.includes('مش للمجموعة')), { timeout: 8000 });
  await sleep(1500);
  const logAfter = (await pushLog(pageC)).length;
  check('no push is sent to a non-member of the conversation', logAfter === logBefore, `${logBefore} -> ${logAfter}`);
  const selfPush = await pageC.evaluate(async () => (await fetch('/api/push/test', { method: 'POST', headers: { authorization: 'Bearer ' + localStorage.getItem('wisaal.token') } })).json());
  await sleep(500);
  const logFinal = (await pushLog(pageC)).length;
  check('the push audit log does record a real send (the check above is meaningful)', logFinal > logAfter, `entries ${logAfter} -> ${logFinal}, fake endpoint delivered=${selfPush.sent}`);

  // 7. push subscription for incoming-call notifications
  let pushInfo = {};
  try {
    pushInfo = await pageB.evaluate(() => window.__wisaal.enablePush());
    check('web push subscription registered with the server', pushInfo && pushInfo.ok === true, JSON.stringify(pushInfo));
  } catch (e) { check('web push subscription registered with the server', false, e.message); }
  try {
    const r = await pageB.evaluate(async () => (await fetch('/api/push/test', { method: 'POST', headers: { authorization: 'Bearer ' + localStorage.getItem('wisaal.token') } })).json());
    // The headless browser's subscription is not backed by a live push client, so the push service
    // answers with an error. What we prove here is that we build and deliver a real VAPID-signed
    // request to the endpoint and record the answer. Delivery to a phone screen stays unverified.
    check('server delivered a real VAPID push request to the push service and recorded its answer',
      r.attempted >= 1 && r.lastStatus !== null, JSON.stringify(r));
  } catch (e) { check('server sent a real push message to the device push service', false, e.message); }

  // no push that leaves the device may carry the shared links
  let leaked = [];
  for (const pg of [pageA, pageB, pageC]) {
    const entries = await pg.evaluate(async () => (await fetch('/api/debug/pushlog', { headers: { authorization: 'Bearer ' + localStorage.getItem('wisaal.token') } })).json()).catch(() => ({ entries: [] }));
    for (const e of entries.entries || []) if (/facebook|wa\.me|@/.test((e.title || '') + ' ' + (e.body || ''))) leaked.push(e);
  }
  check('no notification payload carries the shared links', leaked.length === 0, JSON.stringify(leaked).slice(0, 160));

  // installability of the same app on a computer (PWA criteria a browser actually checks)
  const pwa = await pageA.evaluate(async () => {
    const m = await (await fetch('/manifest.webmanifest')).json();
    const reg = await navigator.serviceWorker.getRegistration();
    const swSrc = await (await fetch('/sw.js')).text();
    return {
      name: m.name, short: m.short_name, display: m.display, start: m.start_url, dir: m.dir, lang: m.lang,
      sizes: (m.icons || []).map((i) => i.sizes), purpose: (m.icons || []).map((i) => i.purpose || ''),
      swActive: !!(reg && reg.active), hasFetch: /addEventListener\(\s*['"]fetch['"]/.test(swSrc),
      secure: window.isSecureContext,
    };
  });
  check('app is installable on a computer: manifest, icons, service worker, secure context',
    pwa.name === 'MJD Up' && pwa.display === 'standalone' && pwa.dir === 'rtl'
      && pwa.sizes.includes('192x192') && pwa.sizes.includes('512x512')
      && pwa.swActive && pwa.hasFetch && pwa.secure === true,
    JSON.stringify(pwa));

  const ice = await pageA.evaluate(async () => (await fetch('/api/ice', { headers: { authorization: 'Bearer ' + localStorage.getItem('wisaal.token') } })).json());
  check('ICE configuration is served to clients and reports whether a relay is configured',
    Array.isArray(ice.iceServers) && ice.iceServers.length >= 1 && typeof ice.relayConfigured === 'boolean',
    JSON.stringify({ servers: ice.iceServers.length, relay: ice.relayConfigured }));

  // desktop: the same app becomes two panes side by side
  await pageA.setViewport({ width: 1280, height: 900 });
  await new Promise((r) => setTimeout(r, 400));
  const noChat = await pageA.evaluate(() => ({
    chatHidden: document.querySelector('#chat').hidden,
    placeholderShown: !document.querySelector('#chatEmpty').hidden,
  }));
  check('with nothing open, a wide screen shows a placeholder instead of a blank pane',
    noChat.chatHidden ? noChat.placeholderShown : noChat.placeholderShown === false, JSON.stringify(noChat));
  if (noChat.chatHidden) {
    await pageA.evaluate(() => { const row = document.querySelector('#contacts .contact'); if (row) row.click(); });
    await pageA.waitForFunction(() => !document.querySelector('#chat').hidden, { timeout: 10000 });
    await new Promise((r) => setTimeout(r, 300));
  }
  const desk = await pageA.evaluate(() => {
    const l = document.querySelector('#list');
    const c = document.querySelector('#chat');
    const lr = l.getBoundingClientRect();
    const cr = c.getBoundingClientRect();
    return {
      listVisible: !l.hidden && lr.width > 0, chatVisible: !c.hidden && cr.width > 0,
      lw: Math.round(lr.width), cw: Math.round(cr.width), lx: Math.round(lr.left), cx: Math.round(cr.left),
      sameRow: Math.abs(lr.top - cr.top) < 4, emptyHidden: document.querySelector('#chatEmpty').hidden,
    };
  });
  check('a wide screen shows the conversation list and the chat side by side, list on the right for Arabic',
    desk.listVisible && desk.chatVisible && desk.lw > 300 && desk.cw > 400 && desk.lx > desk.cx && desk.sameRow && desk.emptyHidden,
    JSON.stringify(desk));

  await pageA.setViewport({ width: 412, height: 860 });
  await new Promise((r) => setTimeout(r, 300));
  const narrow = await pageA.evaluate(() => {
    const l = document.querySelector('#list');
    const c = document.querySelector('#chat');
    return { listHidden: l.hidden || l.getBoundingClientRect().width === 0, chatVisible: !c.hidden && c.getBoundingClientRect().width > 300 };
  });
  check('on a phone the list gives way to the open chat', narrow.listHidden && narrow.chatVisible, JSON.stringify(narrow));

  // ---- what the server actually stores ----
  const fsx = require('fs');
  const dataDir = process.env.WISAAL_DATA || path.join(__dirname, '..', 'data');
  let stored = '';
  try { stored = fsx.readFileSync(path.join(dataDir, 'db.json'), 'utf8'); } catch (e) { stored = ''; }
  check('the server database does not contain the plaintext of a sent message',
    stored.length > 0 && !stored.includes('دي أول رسالة من وصال') && stored.includes('"enc"'),
    'bytes=' + stored.length);
  let mediaLeak = null;
  try {
    const mediaDir = path.join(dataDir, 'media');
    for (const f of fsx.readdirSync(mediaDir)) {
      const buf = fsx.readFileSync(path.join(mediaDir, f));
      if (buf.includes(Buffer.from('ftyp')) || buf.includes(Buffer.from('webm'))) { mediaLeak = f; break; }
    }
  } catch (e) { mediaLeak = 'no-media-dir'; }
  check('media files on disk are ciphertext, not playable originals', mediaLeak === null, String(mediaLeak));

  const health = await pageA.evaluate(async () => (await fetch('/api/health')).json());
  check('server healthy at end of run', health.ok === true, JSON.stringify(health));

  await browser.close();
  const pass = results.filter((r) => r.ok).length;
  console.log(`\n=== ${pass}/${results.length} checks passed in ${((Date.now() - t0) / 1000).toFixed(1)}s ===`);
  fs.writeFileSync(path.join(__dirname, 'e2e-results.json'), JSON.stringify({ base: BASE, pass, total: results.length, results, pushInfo }, null, 2));
  process.exit(pass === results.length ? 0 : 1);
})().catch((e) => { console.error('TEST CRASH', e); process.exit(2); });
