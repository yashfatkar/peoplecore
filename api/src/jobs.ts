import { Router } from 'express';
import { audit } from './audit.js';
import { many, one, pool, transaction, type Db } from './db.js';
import { AppError, page, paging, route } from './http.js';

const MAX_ATTEMPTS = 3;
/** Saved in the caller's transaction, so an email exists only if the change it tells about was saved too. */
export async function queueEmail(tx: Db, orgId: string, to: { name: string; email: string }, subject: string, body: string, key: string) {
  await tx.query(`INSERT INTO jobs (org_id, kind, payload, dedupe_key) VALUES ($1,'email',$2,$3) ON CONFLICT (dedupe_key) DO NOTHING`,
    [orgId, JSON.stringify({ to: to.email, subject, body: `Hello ${to.name.split(' ')[0]},\n\n${body}\n\nPeopleCore` }), key]);
}

/** Practice mail provider. Nothing leaves the app. Addresses at bounce.test always fail, to show how failures look. */
async function deliver(mail: { to: string }) {
  if (mail.to.endsWith('@bounce.test')) throw new Error('Mailbox does not exist');
  return `Practice email to ${mail.to}. No real email was sent.`;
}
/** Reminds people who forgot to clock out. */
async function dailyCheck(tx: Db, orgId: string) {
  const open = await many(tx, `SELECT a.id, a.work_date, e.name, e.email FROM attendance a JOIN employees e ON e.id = a.employee_id
    WHERE a.org_id = $1 AND a.clock_out IS NULL AND a.clock_in < now() - interval '16 hours' AND e.status <> 'left'`, [orgId]);
  for (const a of open) await queueEmail(tx, orgId, a, `Missing clock-out on ${a.work_date}`, `You did not clock out on ${a.work_date}. Please open My attendance and ask for a correction.`, `missing-out:${a.id}`);
  return `${open.length} missing clock-outs found`;
}

/** Takes one waiting job. SKIP LOCKED lets several workers run without doing the same job twice. */
export async function runNextJob(): Promise<boolean> {
  return transaction(async (tx) => {
    const job = await one(tx, `SELECT * FROM jobs WHERE status = 'queued' AND run_at <= now() ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!job) return false;
    await tx.query('SAVEPOINT job');
    try {
      const result = job.kind === 'email' ? await deliver(job.payload) : await dailyCheck(tx, job.org_id);
      await tx.query(`UPDATE jobs SET status = 'done', result = $2, attempts = attempts + 1 WHERE id = $1`, [job.id, result]);
    } catch (e: any) {
      await tx.query('ROLLBACK TO SAVEPOINT job');
      const attempts = job.attempts + 1;
      await tx.query('UPDATE jobs SET attempts = $2, status = $3, result = $4, run_at = now() + make_interval(secs => $5) WHERE id = $1',
        [job.id, attempts, attempts >= MAX_ATTEMPTS ? 'failed' : 'queued', String(e.message).slice(0, 300), 10 * 2 ** attempts]);
      console.error(JSON.stringify({ level: 'error', msg: 'job failed', jobId: job.id, kind: job.kind, attempts, error: e.message }));
    }
    return true;
  });
}
/** Queues today's check once for each company, however many workers ask. */
export const scheduleDaily = () => pool.query(`INSERT INTO jobs (org_id, kind, dedupe_key) SELECT id, 'daily_check', 'daily:' || id || ':' || current_date FROM orgs ON CONFLICT (dedupe_key) DO NOTHING`);

export function startWorker() {
  let stopping = false, nextCheck = 0;
  const loop = (async () => {
    while (!stopping) {
      const worked = await (async () => {
        if (Date.now() > nextCheck) { await scheduleDaily(); nextCheck = Date.now() + 10 * 60_000; }
        return runNextJob();
      })().catch((e) => { console.error(JSON.stringify({ level: 'error', msg: 'worker', error: e.message })); return false; });
      if (!worked) await new Promise((r) => setTimeout(r, 2000));
    }
  })();
  return async () => { stopping = true; await loop; };
}

export const jobRoutes = Router();
route(jobRoutes, 'get', '/jobs', { summary: 'Emails and scheduled checks, with failures', permission: 'jobs.manage' }, async (req) => {
  const p = paging(req);
  const status = ['queued', 'done', 'failed'].includes(String(req.query.status)) ? String(req.query.status) : null;
  const where = `org_id = $1 AND ($2::text IS NULL OR status = $2) AND (coalesce(payload->>'to', '') ILIKE $3 OR coalesce(payload->>'subject', kind) ILIKE $3)`;
  return page(p, await many(pool, `SELECT id, kind, payload->>'to' AS "to", payload->>'subject' AS subject, status, attempts, result, created_at AS "createdAt" FROM jobs WHERE ${where} ORDER BY created_at DESC, id LIMIT $4 OFFSET $5`,
    [req.user.orgId, status, p.like, p.pageSize, p.offset]), (await one(pool, `SELECT count(*) AS n FROM jobs WHERE ${where}`, [req.user.orgId, status, p.like])).n);
});
route(jobRoutes, 'post', '/jobs/:id/retry', { summary: 'Try a failed job again', permission: 'jobs.manage' }, async (req) => transaction(async (tx) => {
  const job = await one(tx, `UPDATE jobs SET status = 'queued', attempts = 0, run_at = now() WHERE id = $1 AND org_id = $2 AND status = 'failed' RETURNING id, status`, [req.params.id, req.user.orgId]);
  if (!job) throw new AppError(409, 'NOT_FAILED', 'Only a failed job can be tried again.');
  await audit(tx, req, 'job.retried', 'job', job.id);
  return job;
}));
