'use strict';
/* The one-time bootstrap path for hosts where you cannot open a shell (a PaaS).

   Rules it must hold:
   - disabled entirely unless WISAAL_BOOTSTRAP_TOKEN is set on the server
   - a wrong token is refused
   - it creates the FIRST administrator only, and refuses forever once one exists
   - it validates the phone, the name and the password like normal registration */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 8799;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA = path.join(__dirname, 'tmp-bootstrap-data');
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: !!ok, extra }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(p, body) {
  const res = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}
async function start(env) {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), WISAAL_TLS: '0', WISAAL_DATA: DATA }, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve) => {
    srv.stdout.on('data', (d) => { if (String(d).includes('wisaal server')) resolve(); });
    setTimeout(resolve, 8000);
  });
  return srv;
}

(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });

  // 1. no token configured: the endpoint must not exist at all
  let srv = await start({});
  try {
    const off = await post('/api/bootstrap', { token: 'anything', phone: '+201000000701', displayName: 'Admin', password: 'bootpass123' });
    check('bootstrap is invisible when no token is configured', off.status === 404, 'status=' + off.status);
  } finally { srv.kill(); await sleep(400); }

  // 2. token configured
  srv = await start({ WISAAL_BOOTSTRAP_TOKEN: 'boot-secret-123' });
  try {
    const wrong = await post('/api/bootstrap', { token: 'nope', phone: '+201000000701', displayName: 'Admin', password: 'bootpass123' });
    check('a wrong bootstrap token is refused', wrong.status === 403, 'status=' + wrong.status);

    const shortPw = await post('/api/bootstrap', { token: 'boot-secret-123', phone: '+201000000701', displayName: 'Admin', password: 'short' });
    check('a short password is refused', shortPw.status === 400, 'status=' + shortPw.status);

    const ok = await post('/api/bootstrap', { token: 'boot-secret-123', phone: '+201000000701', displayName: 'Admin', password: 'bootpass123' });
    check('the right token creates the first administrator', ok.status === 200 && ok.json.ok === true, 'status=' + ok.status);

    const again = await post('/api/bootstrap', { token: 'boot-secret-123', phone: '+201000000702', displayName: 'Second', password: 'bootpass123' });
    check('it refuses once an administrator exists', again.status === 409, 'status=' + again.status);

    const login = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '+201000000701', password: 'bootpass123' }) });
    const lj = await login.json().catch(() => ({}));
    check('the bootstrapped account can sign in and is an admin', login.status === 200 && lj.user && lj.user.isAdmin === true, 'status=' + login.status);
  } finally { await sleep(500); srv.kill(); await sleep(400); }

  // 3. a restart of the same data keeps the account and keeps refusing
  srv = await start({ WISAAL_BOOTSTRAP_TOKEN: 'boot-secret-123' });
  try {
    const again = await post('/api/bootstrap', { token: 'boot-secret-123', phone: '+201000000703', displayName: 'Third', password: 'bootpass123' });
    check('the refusal survives a restart (it is stored, not in memory)', again.status === 409, 'status=' + again.status);
    const login = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '+201000000701', password: 'bootpass123' }) });
    check('the account created before the restart still signs in', login.status === 200, 'status=' + login.status);
  } finally { srv.kill(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true }); }

  const pass = results.filter((r) => r.ok).length;
  console.log(`\n=== ${pass}/${results.length} bootstrap checks passed ===`);
  fs.writeFileSync(path.join(__dirname, 'bootstrap-results.json'), JSON.stringify({ pass, total: results.length, results }, null, 2));
  process.exitCode = pass === results.length ? 0 : 1;
})().catch((e) => { console.error('BOOTSTRAP TEST CRASH', e); process.exitCode = 2; });
