const puppeteer = require('puppeteer-core');
const BASE = process.env.BASE || 'http://127.0.0.1:8791';
const RUN = String(Date.now()).slice(-4);
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const c1 = await b.createBrowserContext(); const c2 = b.defaultBrowserContext();
  const p1 = await c1.newPage(); const p2 = await c2.newPage();
  for (const p of [p1, p2]) await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  async function register(p, nat, name) {
    await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#auth', { visible: true });
    await p.click('.tab[data-mode="register"]');
    await p.waitForFunction(() => !document.querySelector('#nameWrap').hidden);
    await p.type('#displayName', name); await p.select('#cc', '+20'); await p.type('#phone', nat);
    await p.type('#password', 'passw0rd123'); await p.click('#authBtn');
    await p.waitForFunction(() => !document.querySelector('#list').hidden, { timeout: 15000 });
  }
  await register(p1, '100' + RUN + '001', 'محمود سليم');
  await register(p2, '100' + RUN + '002', 'سارة');
  await p1.evaluate(() => window.__wisaal.refresh());
  await p1.click('#btnNewChat');
  await p1.waitForSelector('#directoryList .pick', { timeout: 10000 });
  await p1.evaluate(() => {
    const row = [...document.querySelectorAll('#directoryList .pick')].find((r) => r.textContent.includes('سارة'));
    row.click();
  });
  await p1.waitForFunction(() => !document.querySelector('#chat').hidden, { timeout: 10000 });
  await p1.type('#text', 'أهلاً سارة، دي رسالة تجريبية من MJD Up');
  await p1.click('#btnSend');
  await p1.waitForFunction(() => document.querySelectorAll('#messages .msg.out').length >= 1);
  // a reply from the other side so the chat looks like a real exchange
  await p2.evaluate(() => window.__wisaal.refresh());
  await p2.waitForSelector('#contacts .contact', { timeout: 10000 });
  await p2.evaluate(() => document.querySelector('#contacts .contact').click());
  await p2.waitForFunction(() => !document.querySelector('#chat').hidden, { timeout: 10000 });
  await p2.type('#text', 'وصلت، تمام');
  await p2.click('#btnSend');
  await p1.waitForFunction(() => document.querySelectorAll('#messages .msg:not(.out)').length >= 1, { timeout: 10000 });
  // let the "typing" indicator expire so the shot shows a settled conversation
  await p1.waitForFunction(() => document.querySelector('#typing').hidden, { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 400));
  await p1.screenshot({ path: __dirname + '/shots/11-phone-chat.png' });
  // back to the list, which now shows the conversation and its last message
  await p1.evaluate(() => { const b = document.querySelector('#btnBack'); if (b && !b.hidden) b.click(); });
  await p1.waitForFunction(() => !document.querySelector('#list').hidden && document.querySelectorAll('#contacts .contact').length >= 1, { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 500));
  await p1.screenshot({ path: __dirname + '/shots/12-phone-list.png' });
  console.log('phone screenshots written');
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
