'use strict';
/* Storage for MJD Up.

   Two backends behind one interface:
   - file:     the JSON document and the media files live on disk (the Windows bundle, a VPS).
   - postgres: the same document lives in one row of app_state, media bytes in media_blobs.
               This is what makes a host with an ephemeral disk safe: nothing is lost when the
               service restarts, because nothing lives on its disk.

   Choose with WISAAL_DB_URL (postgres) or WISAAL_DATA (files). Everything else in the server
   works against this interface only. */

const fs = require('fs');
const path = require('path');

function fileStore(opts) {
  const dir = opts.dir;
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const dbFile = path.join(dir, 'db.json');
  return {
    kind: 'file',
    describe: () => 'files at ' + dir,
    async load() {
      if (!fs.existsSync(dbFile)) return null;
      try { return JSON.parse(fs.readFileSync(dbFile, 'utf8')); } catch (e) { console.error('db load failed', e.message); return null; }
    },
    async save(doc) {
      const tmp = dbFile + '.tmp';
      await fs.promises.writeFile(tmp, JSON.stringify(doc));
      await fs.promises.rename(tmp, dbFile);
    },
    async putMedia(id, buf) { await fs.promises.writeFile(path.join(mediaDir, id), buf); },
    async getMedia(id) {
      try { return await fs.promises.readFile(path.join(mediaDir, id)); } catch (e) { return null; }
    },
    async deleteMedia(id) { try { await fs.promises.unlink(path.join(mediaDir, id)); } catch (e) {} },
    async close() {},
  };
}

function pgStore(opts) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: opts.url, ssl: opts.ssl === false ? false : { rejectUnauthorized: false } });
  let ready = null;
  function ensure() {
    if (!ready) {
      ready = (async () => {
        await client.connect();
        await client.query(`CREATE TABLE IF NOT EXISTS app_state (id int PRIMARY KEY, doc jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
        await client.query(`CREATE TABLE IF NOT EXISTS media_blobs (id text PRIMARY KEY, bytes bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
      })();
    }
    return ready;
  }
  return {
    kind: 'postgres',
    describe: () => 'postgres',
    async load() {
      await ensure();
      const r = await client.query('SELECT doc FROM app_state WHERE id = 1');
      return r.rows.length ? r.rows[0].doc : null;
    },
    async save(doc) {
      await ensure();
      await client.query(
        'INSERT INTO app_state (id, doc, updated_at) VALUES (1, $1::jsonb, now()) ON CONFLICT (id) DO UPDATE SET doc = $1::jsonb, updated_at = now()',
        [JSON.stringify(doc)],
      );
    },
    async putMedia(id, buf) {
      await ensure();
      await client.query(
        'INSERT INTO media_blobs (id, bytes) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET bytes = $2',
        [id, buf],
      );
    },
    async getMedia(id) {
      await ensure();
      const r = await client.query('SELECT bytes FROM media_blobs WHERE id = $1', [id]);
      return r.rows.length ? r.rows[0].bytes : null;
    },
    async deleteMedia(id) {
      await ensure();
      await client.query('DELETE FROM media_blobs WHERE id = $1', [id]);
    },
    async close() { try { await client.end(); } catch (e) {} },
  };
}

function createStore(env) {
  const url = env.WISAAL_DB_URL;
  if (url) {
    return pgStore({
      url,
      // a managed Postgres usually needs TLS; WISAAL_DB_NO_SSL=1 is for a local server
      ssl: env.WISAAL_DB_NO_SSL === '1' ? false : true,
    });
  }
  return fileStore({ dir: env.WISAAL_DATA || path.join(__dirname, '..', 'data') });
}

module.exports = { createStore, fileStore, pgStore };
