// The database is one SQLite file in private cloud storage. Each server works on
// its own copy. A change sends the whole file back, and the storage takes it only
// if nobody else saved in between; if somebody did, the change is made again on
// the new file. This suits one shop, not a chain.
//
// files.load(version) -> null (no file yet), { version } (still the same) or { version, data }
// files.save(data, version) -> the new version, or throws TAKEN
// memo is a small shared notepad: get(key), set(key, value). It may forget.
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';

export const TAKEN = 'somebody else saved first';
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const query = (db, sql, args) => db.prepare(sql).all(...args).map((row) => ({ ...row }));

export function database(files, memo, { trust = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shop-'));
  let count = 0, checked = 0, local = null, stale = true, loading = null, line = Promise.resolve();
  const newPath = () => join(dir, `${++count}.db`);

  function use(path, version) {
    const old = local;
    // Read only, so a change that skips tx() fails loudly instead of being lost.
    local = { path, version, db: new DatabaseSync(path, { readOnly: true }) };
    stale = false;
    if (old) { old.db.close(); rmSync(old.path); }
  }
  async function load(seen) {
    const before = local;
    const got = await files.load(before?.version);
    if (local !== before) return; // a change on this server finished first and is newer
    if (!got && before?.version) throw new Error('the shop file is gone');
    if (got?.data || !before) {
      const path = newPath();
      writeFileSync(path, got ? gunzipSync(got.data) : '');
      use(path, got?.version);
    }
    stale = false;
    // Correct the notepad, unless another server wrote on it meanwhile.
    if (local.version !== seen && (await memo.get('version')) === seen) await memo.set('version', local.version);
  }
  // One check covers all the reads of the next moment.
  async function newest(now) {
    if (!now && local && !stale && Date.now() - checked < trust) return;
    const seen = await memo.get('version');
    if (!local?.version || stale || seen !== local.version) await (loading ||= load(seen).finally(() => { loading = null; }));
    checked = Date.now();
  }

  async function attempt(fn) {
    await newest(true);
    const { version } = local, path = newPath();
    copyFileSync(local.path, path);
    const db = new DatabaseSync(path);
    const mark = () => query(db, 'SELECT total_changes() AS n, (SELECT schema_version FROM pragma_schema_version) AS s', []).map((r) => `${r.n} ${r.s}`)[0];
    let kept = false;
    try {
      db.exec('PRAGMA synchronous = OFF; BEGIN');
      const before = mark();
      const out = await fn(async (sql, ...args) => query(db, sql, args));
      const changed = mark() !== before;
      db.exec('COMMIT');
      if (!changed) return out;
      const saved = await files.save(gzipSync(readFileSync(path), { level: 1 }), version).catch((e) => { stale = true; throw e; });
      db.close();
      use(path, saved);
      kept = true;
      await memo.set('version', saved);
      return out;
    } finally {
      if (!kept) { db.close(); rmSync(path); }
    }
  }

  return {
    async sql(sql, ...args) { await newest(); return query(local.db, sql, args); },
    // Runs fn(sql) alone. fn must be safe to repeat.
    async tx(fn) {
      const turn = line;
      let done;
      line = new Promise((r) => { done = r; });
      await turn;
      try {
        for (let n = 1; ; n++) {
          try { return await attempt(fn); } catch (e) { if (e.message !== TAKEN || n === 15) throw e; }
          await wait(20 * n + Math.random() * 60);
        }
      } finally { done(); }
    },
  };
}
