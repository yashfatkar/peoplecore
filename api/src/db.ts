import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { config } from './config.js';

pg.types.setTypeParser(1082, (v) => v); // date stays "2026-01-31"
pg.types.setTypeParser(1700, Number); // numeric
pg.types.setTypeParser(20, Number); // bigint

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  options: `-c search_path=${config.dbSchema},public`,
  ssl: config.dbSsl ? { rejectUnauthorized: false } : undefined,
});
pool.on('error', (e) => console.error(JSON.stringify({ level: 'error', msg: 'idle database connection lost', error: e.message })));

pg.types.setTypeParser(1083, (v) => v.slice(0, 5)); // time stays "09:30"

export type Db = pg.Pool | pg.PoolClient;

export async function many<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows;
}
export async function one<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await db.query(sql, params)).rows[0];
}

/** Everything inside either saves together or not at all. */
export async function transaction<T>(work: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const result = await work(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    tx.release();
  }
}

export async function migrate() {
  await transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(6060606)');
    await tx.query(`CREATE SCHEMA IF NOT EXISTS ${config.dbSchema}`);
    await tx.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())');
    const files = (await readdir(config.migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    for (const name of files) {
      if (await one(tx, 'SELECT 1 FROM schema_migrations WHERE name = $1', [name])) continue;
      await tx.query(await readFile(join(config.migrationsDir, name), 'utf8'));
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
  });
}
