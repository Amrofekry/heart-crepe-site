// The database: Turso online, or a plain SQLite file on a computer.
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const rows = (r) => r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
const run = (on) => async (sql, ...args) => rows(await on.execute({ sql, args }));
const busy = (e) => /SQLITE_BUSY|database is locked/.test(`${e?.code} ${e?.message}`);

export function database(client) {
  // Only one change happens at a time. A second one waits its turn and starts
  // again from fresh data, so fn must be safe to repeat.
  async function tx(fn) {
    for (let attempt = 1; ; attempt++) {
      let t;
      try {
        t = await client.transaction('write');
        const out = await fn(run(t));
        await t.commit();
        return out;
      } catch (e) {
        if (!busy(e) || attempt === 12) throw e;
      } finally {
        t?.close();
      }
      await wait(20 * attempt + Math.random() * 40);
    }
  }
  return { sql: run(client), tx };
}
