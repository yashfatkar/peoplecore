import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { visible, type User } from './access.js';
import { audit } from './audit.js';
import { config } from './config.js';
import { many, one, pool, transaction } from './db.js';
import { AppError, notFound, route } from './http.js';
import { askPython } from './intelligence.js';
import { queueEmail } from './jobs.js';
import { month, openItems } from './payroll.js';
import { policiesFor } from './people.js';
import { addDays, local } from './time.js';
import { balancesOf, calendar, waitingFor } from './work.js';

export const assistantRoutes = Router();
assistantRoutes.use('/assistant', (_req, _res, next) => {
  if (!config.aiEnabled) throw new AppError(503, 'AI_OFF', 'The assistant is switched off. Everything else still works.');
  next();
}, rateLimit({ windowMs: 60_000, limit: config.test ? 1000 : 20, keyGenerator: (req) => (req as Request).user.id, legacyHeaders: false,
  handler: () => { throw new AppError(429, 'TOO_MANY_QUESTIONS', 'Too many questions. Wait one minute.'); } }));

type Doc = { id: string; title: string; text: string; url: string };
/**
 * Collects only what this person may already see. It is read fresh for every question, so deleted policies
 * and removed access disappear at once. Pay amounts, phone numbers and documents are never included.
 */
export async function collectDocs(user: User): Promise<Doc[]> {
  const today = local(new Date(), user.timezone).date;
  const list = (rows: string[]) => (rows.length ? rows.map((r) => `- ${r}`).join('\n') : 'None.');
  const docs: Doc[] = [];
  for (const p of await policiesFor(pool, user))
    for (const [i, part] of p.body.split(/\n\s*\n/).filter((x: string) => x.trim()).slice(0, 40).entries()) docs.push({ id: `policy:${p.id}:${i}`, title: `Policy: ${p.title}`, url: '/policies', text: part.trim().slice(0, 1500) });

  const balances = await balancesOf(pool, user, Number(today.slice(0, 4)));
  docs.push({ id: 'my:balance', title: 'My leave balance, days left', url: '/leave', text: list(balances.map((b) => (b.allowed === null ? `${b.name}: no yearly limit` : `${b.name}: ${b.left} of ${b.allowed} days left`))) });
  const mine = await many(pool, `SELECT t.name AS type, r.start_date, r.end_date, r.days, r.status FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.employee_id = $1 ORDER BY r.start_date DESC LIMIT 5`, [user.id]);
  docs.push({ id: 'my:leave', title: 'My leave requests and their status', url: '/leave', text: list(mine.map((r) => `${r.type}, ${r.start_date} to ${r.end_date}, ${r.days} days, ${r.status}`)) });
  const day = (await calendar(pool, user.orgId, user.id, today, today)).get(today)!;
  docs.push({ id: 'my:shift', title: 'My shift and working hours', url: '/', text: day.shift ? `${day.shift.name}, ${day.shift.start_time} to ${day.shift.end_time}, break ${day.shift.break_minutes} minutes.` : 'You have no shift yet.' });
  const a = await one(pool, `SELECT count(*) AS days, coalesce(sum(worked_minutes), 0) AS worked, count(*) FILTER (WHERE late_minutes > 10) AS late, coalesce(sum(extra_minutes), 0) AS extra FROM attendance WHERE employee_id = $1 AND work_date >= date_trunc('month', $2::date)`, [user.id, today]);
  docs.push({ id: 'my:attendance', title: 'My attendance and overtime this month', url: '/attendance', text: `${a.days} days, ${Math.round(a.worked / 6) / 10} hours worked, ${a.late} late starts, ${Math.round(a.extra / 6) / 10} extra hours.` });
  const holidays = await many(pool, 'SELECT day, name FROM holidays WHERE org_id = $1 AND day >= $2 ORDER BY day LIMIT 5', [user.orgId, today]);
  docs.push({ id: 'company:holidays', title: 'Next company holidays', url: '/leave', text: list(holidays.map((h) => `${h.day}: ${h.name}`)) });
  const slip = await one(pool, `SELECT to_char(r.period, 'YYYY-MM') AS period FROM payslips s JOIN payroll_runs r ON r.id = s.run_id WHERE s.employee_id = $1 AND r.status = 'approved' ORDER BY r.period DESC LIMIT 1`, [user.id]);
  docs.push({ id: 'my:payslip', title: 'My payslips, salary and net pay', url: '/payslips', text: slip ? `Your latest payslip is for ${slip.period}. For your privacy, amounts are shown only on the Payslips page.` : 'You have no payslip yet.' });
  const boss = user.managerId ? await one(pool, 'SELECT name, title FROM employees WHERE id = $1', [user.managerId]) : null;
  docs.push({ id: 'my:manager', title: 'My manager, who I report to', url: '/people', text: boss ? `${boss.name}, ${boss.title}.` : 'You have no manager in PeopleCore.' });

  if (['manager', 'hr', 'admin'].includes(user.role)) {
    const w = await waitingFor(pool, user);
    docs.push({ id: 'team:approvals', title: 'Approvals waiting for me', url: '/approvals', text: list([...w.leave.map((r: any) => `${r.employee}: leave ${r.startDate} to ${r.endDate}, ${r.days} days`), ...w.corrections.map((c: any) => `${c.employee}: attendance correction for ${c.workDate}`)].slice(0, 10)) });
    const params: unknown[] = [];
    const away = await many(pool, `SELECT e.name, r.start_date, r.end_date FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.status = 'approved' AND ${visible(user, 'e', params, false)} AND r.end_date >= $${params.push(today)} AND r.start_date <= $${params.push(addDays(today, 7))} ORDER BY r.start_date LIMIT 20`, params);
    docs.push({ id: 'team:away', title: 'Who in my team is away on leave today and in the next 7 days', url: '/approvals', text: list(away.map((r) => `${r.name}, ${r.start_date} to ${r.end_date}`)) });
  }
  return docs;
}

/** Records how each AI call went, never the question or answer text. */
async function tracked<T extends { provider?: string; promptVersion?: string; tokens?: number }>(req: Request, kind: string, work: () => Promise<T>) {
  const start = Date.now();
  const save = async (outcome: string, r?: T) => (await one(pool, `INSERT INTO ai_requests (org_id, user_id, request_id, kind, provider, prompt_version, latency_ms, tokens, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [req.user.orgId, req.user.id, req.requestId, kind, r?.provider ?? null, r?.promptVersion ?? null, Date.now() - start, r?.tokens ?? null, outcome])).id as string;
  try { const r = await work(); return { ...r, id: await save('ok', r) }; }
  catch (e: any) { await save(e.code ?? 'ERROR'); throw e; }
}

route(assistantRoutes, 'post', '/assistant/ask', { summary: 'Ask about company policies and your own leave, shift and attendance', body: z.strictObject({ question: z.string().trim().min(2).max(500) }) }, async (req, b) => {
  const docs = await collectDocs(req.user);
  const r = await tracked(req, 'ask', async () => z.object({ answer: z.string().max(5000), sources: z.array(z.string()).max(5), confidence: z.enum(['high', 'low', 'none']), provider: z.string(), promptVersion: z.string(), tokens: z.number() })
    .parse(await askPython('/ai/answer', { question: b.question, docs }, req.requestId)));
  // Only sources we actually supplied can be shown, whatever the model says.
  const sources = r.sources.flatMap((id) => docs.filter((d) => d.id === id).map(({ title, url }) => ({ title, url })));
  return { id: r.id, answer: r.answer, confidence: r.confidence, provider: r.provider, sources };
});
route(assistantRoutes, 'post', '/assistant/answers/:id/feedback', { summary: 'Rate or correct an answer', body: z.strictObject({ feedback: z.enum(['good', 'bad']), correction: z.string().trim().max(1000).optional() }) }, async (req, b) => {
  const r = await one(pool, 'UPDATE ai_requests SET feedback = $3, correction = $4 WHERE id = $1 AND user_id = $2 RETURNING id', [req.params.id, req.user.id, b.feedback, b.correction ?? null]);
  if (!r) throw notFound('Answer');
  return { saved: true };
});

// ───────────── Month-end helper: it checks the month and proposes reminders. A person decides, then the app acts.
const step = z.strictObject({ tool: z.literal('send_reminder'), item: z.string().max(100), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(1000) });
const plan = z.object({ reason: z.string().max(1000), steps: z.array(step).max(10) });
type Plan = z.infer<typeof plan> & { steps: { to?: string }[] };
const planColumns = `id, to_char(period, 'YYYY-MM') AS period, state, plan, results`;

route(assistantRoutes, 'post', '/assistant/month-end', { summary: 'Check a month and propose reminders; nothing is sent until you approve', permission: 'payroll.check', status: 201, body: z.strictObject({ period: month }) }, async (req, b) => {
  const waiting = await one(pool, `SELECT ${planColumns} FROM agent_runs WHERE user_id = $1 AND period = $2 AND state = 'waiting_approval'`, [req.user.id, b.period]);
  if (waiting) return waiting;
  const items = await openItems(pool, req.user.orgId, b.period);
  const actionable = items.filter((i) => i.to).slice(0, 10);
  if (!actionable.length) return { id: null, period: b.period.slice(0, 7), state: 'nothing_to_send', plan: { reason: items.length ? `No reminder can help here. ${items.map((i) => i.text).join('. ')}.` : 'Everything is ready. There are no open items in this month.', steps: [] }, results: null };
  const r = await tracked(req, 'month-end', async () => {
    const raw = await askPython('/ai/plan', { period: b.period.slice(0, 7), items: actionable.map((i) => ({ key: i.key, kind: i.kind, text: i.text })) }, req.requestId);
    const safe = plan.safeParse(raw);
    // The model may only pick from the items we gave it. It never chooses who gets an email.
    if (!safe.success || safe.data.steps.some((s) => !actionable.some((i) => i.key === s.item))) throw new AppError(502, 'BAD_PLAN', 'The assistant gave an unusable plan. Nothing was sent.');
    return { ...safe.data, provider: raw.provider, promptVersion: raw.promptVersion, tokens: raw.tokens };
  });
  const steps = r.steps.map((s) => ({ ...s, to: actionable.find((i) => i.key === s.item)!.to!.name }));
  return transaction(async (tx) => {
    const run = await one(tx, `INSERT INTO agent_runs (org_id, user_id, period, state, plan) VALUES ($1,$2,$3,'waiting_approval',$4) RETURNING ${planColumns}`, [req.user.orgId, req.user.id, b.period, JSON.stringify({ reason: r.reason, steps })]);
    await audit(tx, req, 'plan.proposed', 'plan', run.id, { period: b.period, reminders: steps.length });
    return run;
  });
});
route(assistantRoutes, 'post', '/assistant/month-end/:id/decision', { summary: 'Approve or reject the reminders (safe to repeat)', permission: 'payroll.check', body: z.strictObject({ approve: z.boolean() }) }, async (req, b) => transaction(async (tx) => {
  const run = await one(tx, 'SELECT * FROM agent_runs WHERE id = $1 AND user_id = $2 FOR UPDATE', [req.params.id, req.user.id]);
  if (!run) throw notFound('Plan');
  if (run.state !== 'waiting_approval') return { state: run.state, results: run.results, repeated: true };
  const state = b.approve ? 'completed' : 'rejected', results: string[] = [];
  if (b.approve) {
    // The month is checked again now, because items may have been finished since the plan was made.
    const still = new Map((await openItems(tx, req.user.orgId, run.period)).map((i) => [i.key, i]));
    for (const [i, s] of (run.plan as Plan).steps.entries()) {
      const to = still.get(s.item)?.to;
      if (!to) { results.push(`Skipped, already finished: ${s.subject}`); continue; }
      await queueEmail(tx, req.user.orgId, to, s.subject, s.body, `plan:${run.id}:${i}`);
      results.push(`Reminder queued for ${to.name}`);
    }
  }
  await tx.query('UPDATE agent_runs SET state = $2, results = $3, decided_by = $4, decided_at = now() WHERE id = $1', [run.id, state, JSON.stringify(results), req.user.id]);
  await audit(tx, req, `plan.${state}`, 'plan', run.id, { results: results.length });
  return { state, results };
}));
