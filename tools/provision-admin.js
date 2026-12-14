#!/usr/bin/env node
/* Local, offline provisioning of the first administrator.
   Run this on the host (or from a machine that can reach the database) with the server stopped.
   Nothing over the network can create an admin, on purpose: a stranger who reaches the box first
   must not be able to claim it.

   Works against either storage backend:
     node tools/provision-admin.js --data data --phone +2010... --name Mahmoud --password '...'
     WISAAL_DB_URL=postgres://... node tools/provision-admin.js --phone +2010... --name Mahmoud --password '...' */
const crypto = require('crypto');
const path = require('path');
const { createStore } = require(path.join(__dirname, '..', 'server', 'store.js'));

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : null; };
const dataDir = arg('data') || process.env.WISAAL_DATA || path.join(__dirname, '..', 'data');
const phone = (arg('phone') || '').replace(/[\s-()]/g, '');
const name = arg('name') || 'Admin';
const password = arg('password') || '';

if (!/^\+\d{8,15}$/.test(phone)) { console.error('need --phone in international format, e.g. --phone +201000000001'); process.exit(1); }
if (password.length < 10) { console.error('need --password of at least 10 characters (this is the admin account)'); process.exit(1); }

(async () => {
  const store = createStore(Object.assign({}, process.env, { WISAAL_DATA: dataDir }));
  const doc = (await store.load()) || {};
  const db = Object.assign({ users: {}, sessions: {}, conversations: {}, messages: [], pushSubs: {}, vapid: null, calls: [], media: {}, pushLog: [], invites: {} }, doc);

  if (Object.values(db.users).some((u) => u.phone === phone)) { console.error('that number already has an account'); process.exit(1); }
  if (Object.values(db.users).some((u) => u.isAdmin)) { console.error('an admin already exists'); process.exit(1); }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  const id = 'u_' + crypto.randomBytes(8).toString('hex');
  db.users[id] = {
    id, phone, displayName: name, salt, hash, avatarColor: '#2DD4BF',
    createdAt: Date.now(), isAdmin: true, provisionedLocally: true,
  };
  await store.save(db);
  await store.close();
  console.log(`admin provisioned: ${id} ${phone} (${name}) in ${store.describe()}. Start the server now; sign in with that number.`);
})().catch((e) => { console.error('provisioning failed:', e.message); process.exit(1); });
