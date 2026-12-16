// Local dev/test only. Production imports no Node modules.
import { DatabaseSync } from 'node:sqlite';

export function localD1() {
  const sql = new DatabaseSync(':memory:');
  function statement(query, values = []) {
    function execute() {
      const results = sql.prepare(query).all(...values);
      const { changes } = sql.prepare('SELECT changes() AS changes').get();
      return { success: true, results, meta: { changes } };
    }
    return {
      bind(...params) {
        return statement(query, params);
      },
      execute,
      async run() {
        return execute();
      },
      async all() {
        return execute();
      },
      async first(field) {
        const r = execute().results[0];
        return field ? (r?.[field] ?? null) : (r ?? null);
      },
    };
  }
  return {
    prepare: statement,
    close() {
      sql.close();
    },
    async batch(statements) {
      // No promise may interleave this synchronous test transaction.
      sql.exec('BEGIN IMMEDIATE');
      try {
        const rows = statements.map((s) => s.execute());
        sql.exec('COMMIT');
        return rows;
      } catch (e) {
        sql.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
