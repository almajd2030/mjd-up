const puppeteer = require('puppeteer-core');
const BASE = process.env.BASE || 'http://127.0.0.1:8791';
const RUN = String(Date.now()).slice(-4);
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const c1 = await b.createBrowserContext(); const c2 = b.defaultBrowserContext();
  const p1 = await c1.newPage(); const p2 = await c2.newPage();
  await p1.setViewport({ width: 1280, height: 800 });
  await p2.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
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
  await p1.type('#text', 'رسالة من الكمبيوتر');
  await p1.click('#btnSend');
  await p1.waitForFunction(() => document.querySelectorAll('#messages .msg.out').length >= 1);
  await new Promise((r) => setTimeout(r, 500));
  await p1.screenshot({ path: __dirname + '/shots/10-desktop-chat.png' });
  console.log('desktop screenshot written');
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
