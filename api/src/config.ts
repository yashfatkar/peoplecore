const env = process.env;
const prod = env.NODE_ENV === 'production';

function secret(name: string): string {
  const value = env[name];
  if (value && value.length >= 24) return value;
  if (prod) throw new Error(`${name} must be set to at least 24 characters`);
  return `dev-only-${name}-not-for-real-use`;
}

export const config = {
  port: Number(env.API_PORT ?? 4000),
  databaseUrl: env.DATABASE_URL ?? 'postgres://peoplecore:peoplecore@localhost:5432/peoplecore',
  dbSchema: (env.DB_SCHEMA ?? 'peoplecore').replace(/[^a-z0-9_]/g, ''),
  dbSsl: env.DB_SSL === 'true',
  redisUrl: env.REDIS_URL,
  jwtSecret: secret('JWT_SECRET'),
  documentKey: secret('DOCUMENT_KEY'),
  internalToken: secret('INTERNAL_TOKEN'),
  intelligenceUrl: env.INTELLIGENCE_URL ?? 'http://127.0.0.1:8000',
  cookieSecure: env.COOKIE_SECURE === 'true',
  demoSeed: env.DEMO_SEED === 'true',
  aiEnabled: env.AI_ENABLED !== 'false',
  inlineWorker: env.INLINE_WORKER === 'true',
  migrationsDir: env.MIGRATIONS_DIR ?? new URL('../../db/migrations', import.meta.url).pathname,
  test: env.NODE_ENV === 'test',
};
