import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { assistantRoutes } from './assistant.js';
import { accountRoutes, authRoutes, requireUser } from './auth.js';
import { config } from './config.js';
import { one, pool } from './db.js';
import { documented, errorHandler, notFound } from './http.js';
import { jobRoutes } from './jobs.js';
import { payrollRoutes } from './payroll.js';
import { peopleRoutes } from './people.js';
import { redis, reportRoutes } from './reports.js';
import { workRoutes } from './work.js';

const stats = { requests: 0, errors: 0, totalMs: 0 };

function openApi() {
  const error = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
  const paths: any = {};
  for (const r of documented) {
    const path = r.path.replace(/:(\w+)/g, '{$1}');
    (paths[path] ??= {})[r.method] = {
      summary: r.summary, tags: [path.split('/')[1]], security: r.public ? [] : [{ session: [] }],
      ...(r.permission && { 'x-permission': r.permission }),
      parameters: [...r.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })),
      ...(r.body && { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(r.body, { io: 'input', unrepresentable: 'any', target: 'openapi-3.0' }) } } } }),
      responses: { [r.status ?? 200]: { description: 'Success' }, 400: error, 401: error, 403: error, 404: error, 409: error },
    };
  }
  return {
    openapi: '3.0.3', info: { title: 'PeopleCore API', version: '1.0.0', description: 'Sign in with POST /auth/login first. Every change (POST, PATCH, PUT, DELETE) also needs the header X-PeopleCore: 1. Lists return data, page, pageSize and total.' },
    servers: [{ url: '/api/v1' }], paths,
    components: {
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'pc_access' } },
      schemas: { Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {}, requestId: { type: 'string' } } } } } },
    },
  };
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.set('X-Request-Id', req.requestId);
    const start = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - start;
      stats.requests++; stats.totalMs += ms; if (res.statusCode >= 500) stats.errors++;
      if (!config.test) console.log(JSON.stringify({ level: 'info', requestId: req.requestId, method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms, user: req.user?.id }));
    });
    next();
  });
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  app.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
  app.get('/ready', async (_req, res) => {
    const database = await pool.query('SELECT 1').then(() => 'ok', () => 'down');
    const intelligence = await fetch(`${config.intelligenceUrl}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? 'ok' : 'down'), () => 'down');
    res.status(database === 'ok' ? 200 : 503).json({ database, intelligence, cache: redis ? redis.status : 'not used' });
  });
  app.get('/api/v1/openapi.json', (_req, res) => { res.json(openApi()); });
  app.get('/metrics', async (req, res) => {
    if (req.get('x-internal-token') !== config.internalToken) throw notFound('Page');
    const queue = await one(pool, `SELECT count(*) FILTER (WHERE status = 'queued') AS queued, count(*) FILTER (WHERE status = 'failed') AS failed FROM jobs`);
    const ai = await one(pool, `SELECT count(*) AS n, count(*) FILTER (WHERE outcome <> 'ok') AS failed, coalesce(sum(tokens), 0) AS tokens FROM ai_requests WHERE created_at > now() - interval '1 day'`);
    res.type('text/plain').send([`http_requests_total ${stats.requests}`, `http_errors_total ${stats.errors}`, `http_request_ms_sum ${stats.totalMs}`, `jobs_queued ${queue.queued}`, `jobs_failed ${queue.failed}`,
      `ai_requests_24h ${ai.n}`, `ai_failures_24h ${ai.failed}`, `ai_tokens_24h ${ai.tokens}`, ''].join('\n'));
  });

  app.use('/api/v1', authRoutes);
  app.use('/api/v1', requireUser, accountRoutes, peopleRoutes, workRoutes, payrollRoutes, jobRoutes, reportRoutes, assistantRoutes);
  app.use(() => { throw notFound('Page'); });
  app.use(errorHandler);
  return app;
}
