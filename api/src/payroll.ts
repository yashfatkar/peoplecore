import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { can, loadEmployee, type User } from './access.js';
import { audit } from './audit.js';
import { many, one, pool, transaction, type Db } from './db.js';
import { AppError, conflict, isoDate, notFound, page, paging, route, text } from './http.js';
import { askPython } from './intelligence.js';
import { queueEmail } from './jobs.js';
import { lastDayOf, local } from './time.js';
import { assertOpen, calendar, payrollLock } from './work.js';

export const payrollRoutes = Router();
export const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/, 'Choose a month.').transform((m) => `${m}-01`);
const amount = z.number('Enter an amount.').positive('Enter an amount above zero.').max(99_999_999).multipleOf(0.01, 'Use at most 2 decimals.');
export const payrollRules = z.strictObject({
  dayDivisor: z.enum(['calendar', 'working']), // is a day's pay 1/31 of the month, or 1/22?
  overtimeRate: z.number().min(1).max(3),
  overtimeAfterMinutes: z.number().int().min(0).max(120),
  maxOvertimeMinutesPerDay: z.number().int().min(0).max(480),
  hoursPerDay: z.number().min(1).max(12),
  rounding: z.enum(['0.01', '1']),
});
type Rules = z.infer<typeof payrollRules>;
const rulesOf = async (db: Db, orgId: string) => payrollRules.parse((await one(db, 'SELECT payroll_rules FROM orgs WHERE id = $1', [orgId])).payroll_rules);

/** Everything the calculation needs for one month. The same data always gives the same list, so it can be fingerprinted. */
export async function collectInputs(db: Db, orgId: string, period: string) {
  const end = lastDayOf(period), rules: Rules = await rulesOf(db, orgId);
  // Money travels as text. A JavaScript number could change the last digit.
  const components = await many(db, `SELECT name, kind, method, value::text, max_amount::text AS "maxAmount" FROM pay_components WHERE org_id = $1 AND active ORDER BY kind DESC, name`, [orgId]);
  const people = await many(db, `SELECT e.id, e.code, e.name, e.joined_on, e.last_day,
      (SELECT monthly_basic::text FROM salaries s WHERE s.employee_id = e.id AND s.effective_from <= least($3::date, e.last_day) ORDER BY s.effective_from DESC LIMIT 1) AS basic,
      (SELECT coalesce(sum(d.amount), 0) FROM leave_days d JOIN leave_requests r ON r.id = d.request_id JOIN leave_types t ON t.id = r.leave_type_id
        WHERE d.employee_id = e.id AND d.day BETWEEN $2 AND $3 AND r.status = 'approved' AND NOT t.paid)::text AS "unpaidDays",
      (SELECT coalesce(sum(least(a.extra_minutes, $5::int)), 0) FROM attendance a WHERE a.employee_id = e.id AND a.work_date BETWEEN $2 AND $3 AND a.clock_out IS NOT NULL AND a.extra_minutes >= greatest($4::int, 1)) AS "overtimeMinutes",
      (SELECT coalesce(json_agg(json_build_object('label', j.label, 'kind', j.kind, 'amount', j.amount::text) ORDER BY j.id), '[]') FROM pay_adjustments j WHERE j.employee_id = e.id AND j.period = $2) AS adjustments
    FROM employees e WHERE e.org_id = $1 AND e.joined_on <= $3 AND (e.last_day IS NULL OR e.last_day >= $2) ORDER BY e.code`, [orgId, period, end, rules.overtimeAfterMinutes, rules.maxOvertimeMinutesPerDay]);
  const employees = [];
  for (const { joined_on, last_day, ...p } of people) {
    const days = [...(await calendar(db, orgId, p.id, period, end))];
    const employed = days.filter(([d]) => d >= joined_on && (!last_day || d <= last_day));
    employees.push({ ...p, calendarDays: days.length, employedCalendarDays: employed.length, workingDays: days.filter(([, d]) => d.working).length, employedWorkingDays: employed.filter(([, d]) => d.working).length });
  }
  return { rules: { ...rules, overtimeRate: String(rules.overtimeRate), hoursPerDay: String(rules.hoursPerDay) }, components, employees };
}
const fingerprint = (inputs: unknown) => createHash('sha256').update(JSON.stringify(inputs)).digest('hex');

export type OpenItem = { key: string; kind: 'missing_clock_out' | 'correction_waiting' | 'leave_waiting' | 'no_salary'; text: string; to: { id: string; name: string; email: string } | null };
/** Things that must be finished before a month can be paid, and who has to act. */
export async function openItems(db: Db, orgId: string, period: string): Promise<OpenItem[]> {
  const end = lastDayOf(period);
  const hr = `(SELECT h.id FROM employees h WHERE h.org_id = e.org_id AND h.role IN ('hr','admin') AND h.status <> 'left' AND h.id <> e.id ORDER BY h.role DESC, h.code LIMIT 1)`;
  const rows = await many(db, `
    SELECT 'missing_clock_out' AS kind, a.id, e.name || ' did not clock out on ' || a.work_date AS text, e.id AS to_id, a.work_date AS at FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.org_id = $1 AND a.work_date BETWEEN $2 AND $3 AND a.clock_out IS NULL
      AND NOT EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.employee_id = a.employee_id AND c.work_date = a.work_date AND c.status = 'pending')
    UNION ALL SELECT 'correction_waiting', c.id, e.name || ' waits for a correction of ' || c.work_date, coalesce(e.manager_id, ${hr}), c.work_date FROM attendance_corrections c JOIN employees e ON e.id = c.employee_id WHERE c.org_id = $1 AND c.work_date BETWEEN $2 AND $3 AND c.status = 'pending'
    UNION ALL SELECT 'leave_waiting', r.id, e.name || ' waits for a leave decision from ' || r.start_date, CASE WHEN r.steps[r.step] = 'manager' THEN e.manager_id ELSE ${hr} END, r.start_date FROM leave_requests r JOIN employees e ON e.id = r.employee_id
      WHERE r.org_id = $1 AND r.status = 'pending' AND EXISTS (SELECT 1 FROM leave_days d WHERE d.request_id = r.id AND d.day BETWEEN $2 AND $3)
    UNION ALL SELECT 'no_salary', e.id, e.name || ' has no salary yet', NULL, e.joined_on FROM employees e WHERE e.org_id = $1 AND e.joined_on <= $3 AND (e.last_day IS NULL OR e.last_day >= $2) AND NOT EXISTS (SELECT 1 FROM salaries s WHERE s.employee_id = e.id AND s.effective_from <= least($3::date, e.last_day))
    ORDER BY at, text`, [orgId, period, end]);
  const people = new Map((await many(db, 'SELECT id, name, email FROM employees WHERE id = ANY($1)', [rows.map((r) => r.to_id).filter(Boolean)])).map((p) => [p.id, p]));
  return rows.map((r) => ({ key: `${r.kind}:${r.id}`, kind: r.kind, text: r.text, to: people.get(r.to_id) ?? null }));
}

// ───────────── Runs
const runColumns = `r.id, to_char(r.period, 'YYYY-MM') AS period, r.status, p.name AS "preparedBy", a.name AS "approvedBy", r.approved_at AS "approvedAt", r.exported_at AS "exportedAt"`;
const runFrom = 'FROM payroll_runs r JOIN employees p ON p.id = r.prepared_by LEFT JOIN employees a ON a.id = r.approved_by';
async function loadRun(db: Db, user: User, id: string, lock = false) {
  const r = await one(db, `SELECT * FROM payroll_runs WHERE id = $1 AND org_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, user.orgId]);
  if (!r) throw notFound('Payroll run');
  return r;
}
route(payrollRoutes, 'get', '/payroll/runs', { summary: 'Payroll months', permission: 'payroll.read' }, async (req) => ({
  data: await many(pool, `SELECT ${runColumns}, (SELECT sum(net) FROM payslips s WHERE s.run_id = r.id) AS net, (SELECT count(*) FROM payslips s WHERE s.run_id = r.id) AS people ${runFrom} WHERE r.org_id = $1 ORDER BY r.period DESC LIMIT 120`, [req.user.orgId]),
}));
route(payrollRoutes, 'post', '/payroll/runs', { summary: 'Start a month (each month exists once)', permission: 'payroll.prepare', status: 201, body: z.strictObject({ period: month }) }, async (req, b) => transaction(async (tx) => {
  if (b.period > local(new Date(), req.user.timezone).date) throw new AppError(400, 'INVALID_INPUT', 'This month has not started.', [{ field: 'period', message: 'This month has not started.' }]);
  const r = await one(tx, 'INSERT INTO payroll_runs (org_id, period, prepared_by) VALUES ($1,$2,$3) ON CONFLICT (org_id, period) DO NOTHING RETURNING id', [req.user.orgId, b.period, req.user.id]);
  if (!r) throw conflict('MONTH_EXISTS', 'Payroll for this month already exists. A month cannot be paid twice.');
  await audit(tx, req, 'payroll.started', 'payroll', r.id, { period: b.period });
  return r;
}));
route(payrollRoutes, 'get', '/payroll/runs/:id', { summary: 'One month with its payslips and open items', permission: 'payroll.read' }, async (req) => {
  const r = await loadRun(pool, req.user, req.params.id as string);
  return {
    ...(await one(pool, `SELECT ${runColumns} ${runFrom} WHERE r.id = $1`, [r.id])), preparedByMe: r.prepared_by === req.user.id, monthOver: lastDayOf(r.period) < local(new Date(), req.user.timezone).date,
    openItems: r.status === 'approved' ? [] : (await openItems(pool, req.user.orgId, r.period)).map(({ key, text }) => ({ key, text })),
    payslips: await many(pool, `SELECT s.id, e.code, e.name, s.gross, s.deductions, s.net, s.facts FROM payslips s JOIN employees e ON e.id = s.employee_id WHERE s.run_id = $1 ORDER BY e.code`, [r.id]),
  };
});
const engineResult = z.object({ payslips: z.array(z.object({ employeeId: z.string(), gross: z.string(), deductions: z.string(), net: z.string(), lines: z.array(z.object({ name: z.string(), kind: z.enum(['earning', 'deduction']), amount: z.string(), how: z.string() })), facts: z.record(z.string(), z.unknown()) })) });
route(payrollRoutes, 'post', '/payroll/runs/:id/calculate', { summary: 'Calculate, or calculate again, until the month is approved', permission: 'payroll.prepare' }, async (req) => {
  const run = await loadRun(pool, req.user, req.params.id as string);
  if (run.status === 'approved') throw conflict('MONTH_CLOSED', 'This month is approved and cannot change.');
  const inputs = await collectInputs(pool, req.user.orgId, run.period);
  const missing = inputs.employees.filter((e) => !e.basic).map((e) => e.name);
  if (missing.length) throw conflict('NO_SALARY', `Add a salary first for: ${missing.join(', ')}.`);
  if (!inputs.employees.length) throw conflict('NOBODY', 'Nobody worked here in this month.');
  const { payslips } = engineResult.parse(await askPython('/payroll/calculate', inputs, req.requestId));
  if (payslips.length !== inputs.employees.length || inputs.employees.some((e, i) => e.id !== payslips[i].employeeId)) throw new AppError(502, 'BAD_RESULT', 'The payroll service gave an incomplete result. Nothing was changed.');
  return transaction(async (tx) => {
    const now = await loadRun(tx, req.user, run.id, true);
    if (now.status === 'approved') throw conflict('MONTH_CLOSED', 'This month is approved and cannot change.');
    await tx.query('DELETE FROM payslips WHERE run_id = $1', [run.id]);
    for (const p of payslips) await tx.query('INSERT INTO payslips (org_id, run_id, employee_id, gross, deductions, net, lines, facts) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [req.user.orgId, run.id, p.employeeId, p.gross, p.deductions, p.net, JSON.stringify(p.lines), JSON.stringify(p.facts)]);
    // Whoever calculates last is the preparer, and the preparer can never approve.
    await tx.query(`UPDATE payroll_runs SET status = 'calculated', inputs_hash = $2, prepared_by = $3 WHERE id = $1`, [run.id, fingerprint(inputs), req.user.id]);
    await audit(tx, req, 'payroll.calculated', 'payroll', run.id, { people: payslips.length });
    return { status: 'calculated', people: payslips.length };
  });
});
route(payrollRoutes, 'post', '/payroll/runs/:id/approve', { summary: 'Approve a finished month; done by a second person and never changed afterwards', permission: 'payroll.approve' }, async (req) => transaction(async (tx) => {
  await payrollLock(tx, req.user.orgId, true);
  const run = await loadRun(tx, req.user, req.params.id as string, true);
  if (run.status === 'approved') return { status: 'approved', repeated: true };
  if (run.status !== 'calculated') throw conflict('NOT_CALCULATED', 'Calculate this month first.');
  if (run.prepared_by === req.user.id) throw new AppError(403, 'SAME_PERSON', 'The person who prepared payroll cannot approve it.');
  if (lastDayOf(run.period) >= local(new Date(), req.user.timezone).date) throw conflict('MONTH_NOT_OVER', 'This month is not over yet. You can approve it from the first day of next month.');
  const open = await openItems(tx, req.user.orgId, run.period);
  if (open.length) throw conflict('OPEN_ITEMS', `Finish these first: ${open.slice(0, 5).map((o) => o.text).join('; ')}.`);
  if (fingerprint(await collectInputs(tx, req.user.orgId, run.period)) !== run.inputs_hash) throw conflict('OUT_OF_DATE', 'Attendance, leave or pay changed after the calculation. Ask payroll to calculate again.');
  await tx.query(`UPDATE payroll_runs SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [run.id, req.user.id]);
  for (const e of await many(tx, `SELECT e.id, e.name, e.email FROM payslips s JOIN employees e ON e.id = s.employee_id WHERE s.run_id = $1 AND e.status <> 'left'`, [run.id]))
    await queueEmail(tx, req.user.orgId, e, 'Your payslip is ready', `Your payslip for ${run.period.slice(0, 7)} is ready. Sign in to PeopleCore to see it.`, `payslip:${run.id}:${e.id}`);
  await audit(tx, req, 'payroll.approved', 'payroll', run.id, { period: run.period });
  return { status: 'approved' };
}));
/** Quotes a CSV cell and stops spreadsheet programs from running it as a formula. */
const cell = (v: unknown) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`; };
route(payrollRoutes, 'get', '/payroll/runs/:id/bank-file', { summary: 'Practice bank file (CSV) for an approved month. Made-up accounts; no bank can use it', permission: 'payroll.read' }, async (req, _b, res) => {
  const run = await loadRun(pool, req.user, req.params.id as string);
  if (run.status !== 'approved') throw conflict('NOT_APPROVED', 'Only an approved month can be exported.');
  const rows = await many(pool, `SELECT e.code, e.name, e.bank_account, s.net::text FROM payslips s JOIN employees e ON e.id = s.employee_id WHERE s.run_id = $1 AND s.net > 0 ORDER BY e.code`, [run.id]);
  await pool.query('UPDATE payroll_runs SET exported_at = coalesce(exported_at, now()) WHERE id = $1', [run.id]);
  await audit(pool, req, 'payroll.exported', 'payroll', run.id, { people: rows.length });
  // The reference is the same in every export, so a bank would notice a file that is sent twice.
  const lines = [['note', 'reference', 'code', 'name', 'account', 'amount'], ...rows.map((r) => ['PRACTICE FILE - NOT A PAYMENT', `PC-${run.period.slice(0, 7)}-${r.code}`, r.code, r.name, r.bank_account, r.net])];
  res.attachment(`practice-bank-file-${run.period.slice(0, 7)}.csv`).type('text/csv').send(lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n');
});

// ───────────── Payslips
route(payrollRoutes, 'get', '/payslips', { summary: 'Your own payslips' }, async (req) => {
  const p = paging(req);
  const from = `FROM payslips s JOIN payroll_runs r ON r.id = s.run_id WHERE s.employee_id = $1 AND r.status = 'approved'`;
  return page(p, await many(pool, `SELECT s.id, to_char(r.period, 'YYYY-MM') AS period, s.gross, s.deductions, s.net ${from} ORDER BY r.period DESC LIMIT $2 OFFSET $3`, [req.user.id, p.pageSize, p.offset]), (await one(pool, `SELECT count(*) AS n ${from}`, [req.user.id])).n);
});
route(payrollRoutes, 'get', '/payslips/:id', { summary: 'One payslip: your own after approval, or any for payroll' }, async (req) => {
  const s = await one(pool, `SELECT s.id, s.employee_id, to_char(r.period, 'YYYY-MM') AS period, r.status, e.name, e.code, e.title, o.name AS company, s.gross, s.deductions, s.net, s.lines, s.facts FROM payslips s JOIN payroll_runs r ON r.id = s.run_id JOIN employees e ON e.id = s.employee_id JOIN orgs o ON o.id = s.org_id
    WHERE s.id = $1 AND s.org_id = $2`, [req.params.id, req.user.orgId]);
  const own = s?.employee_id === req.user.id && s.status === 'approved';
  if (!s || (!own && !can(req.user, 'payroll.read'))) {
    if (s) await audit(pool, req, 'payslip.refused', 'payslip', s.id);
    throw notFound('Payslip');
  }
  if (!own) await audit(pool, req, 'payslip.opened', 'payslip', s.id);
  const { employee_id, ...shown } = s;
  return shown;
});

// ───────────── Salaries, pay parts, one-time changes and rules
/** Nobody sets their own pay. */
const notOwnPay = (user: User, employeeId: string) => { if (user.id === employeeId) throw new AppError(403, 'OWN_PAY', 'You cannot change your own pay.'); };
route(payrollRoutes, 'get', '/payroll/salaries', { summary: 'Current monthly basic pay of everyone', permission: 'payroll.read' }, async (req) => ({
  data: await many(pool, `SELECT e.id, e.code, e.name, s.monthly_basic AS "monthlyBasic", s.effective_from AS "effectiveFrom" FROM employees e LEFT JOIN LATERAL (SELECT * FROM salaries s WHERE s.employee_id = e.id ORDER BY s.effective_from DESC LIMIT 1) s ON true WHERE e.org_id = $1 AND e.status <> 'left' ORDER BY e.code`, [req.user.orgId]),
}));
route(payrollRoutes, 'put', '/payroll/salaries/:employeeId', { summary: 'Set a person\'s monthly basic pay from a date', permission: 'payroll.read', body: z.strictObject({ monthlyBasic: amount, effectiveFrom: isoDate }) }, async (req, b) => transaction(async (tx) => {
  const e = await loadEmployee(tx, req.user, req.params.employeeId as string);
  notOwnPay(req.user, e.id);
  await assertOpen(tx, req.user.orgId, b.effectiveFrom);
  await tx.query('INSERT INTO salaries (org_id, employee_id, effective_from, monthly_basic) VALUES ($1,$2,$3,$4) ON CONFLICT (employee_id, effective_from) DO UPDATE SET monthly_basic = excluded.monthly_basic', [req.user.orgId, e.id, b.effectiveFrom, b.monthlyBasic]);
  await audit(tx, req, 'salary.changed', 'employee', e.id, { effectiveFrom: b.effectiveFrom }); // the amount is left out of the log
  return { saved: true };
}));
const component = z.strictObject({ name: text(80), kind: z.enum(['earning', 'deduction']), method: z.enum(['fixed', 'percent_of_basic']), value: z.number('Enter a number.').min(0).max(99_999_999).multipleOf(0.01), maxAmount: z.number().min(0).max(99_999_999).multipleOf(0.01).nullable().default(null), active: z.boolean().default(true) })
  .refine((c) => c.method === 'fixed' || c.value <= 100, { path: ['value'], message: 'A percentage cannot be above 100.' });
const componentColumns = 'id, name, kind, method, value, max_amount AS "maxAmount", active';
route(payrollRoutes, 'get', '/payroll/components', { summary: 'Allowances and deductions', permission: 'payroll.read' }, async (req) => ({ data: await many(pool, `SELECT ${componentColumns} FROM pay_components WHERE org_id = $1 ORDER BY kind DESC, name`, [req.user.orgId]) }));
route(payrollRoutes, 'post', '/payroll/components', { summary: 'Add an allowance or deduction for everyone', permission: 'payroll.read', status: 201, body: component }, async (req, b) => transaction(async (tx) => {
  const c = await one(tx, `INSERT INTO pay_components (org_id, name, kind, method, value, max_amount, active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${componentColumns}`, [req.user.orgId, b.name, b.kind, b.method, b.value, b.maxAmount, b.active]);
  await audit(tx, req, 'component.added', 'component', c.id, b);
  return c;
}));
route(payrollRoutes, 'put', '/payroll/components/:id', { summary: 'Change an allowance or deduction', permission: 'payroll.read', body: component }, async (req, b) => transaction(async (tx) => {
  const c = await one(tx, `UPDATE pay_components SET name = $3, kind = $4, method = $5, value = $6, max_amount = $7, active = $8 WHERE id = $1 AND org_id = $2 RETURNING ${componentColumns}`, [req.params.id, req.user.orgId, b.name, b.kind, b.method, b.value, b.maxAmount, b.active]);
  if (!c) throw notFound('Pay part');
  await audit(tx, req, 'component.changed', 'component', c.id, b);
  return c;
}));
route(payrollRoutes, 'get', '/payroll/adjustments', { summary: 'One-time additions and deductions', permission: 'payroll.read' }, async (req) => ({
  data: await many(pool, `SELECT j.id, e.name AS employee, to_char(j.period, 'YYYY-MM') AS period, j.kind, j.label, j.amount FROM pay_adjustments j JOIN employees e ON e.id = j.employee_id WHERE j.org_id = $1 ORDER BY j.period DESC, e.name LIMIT 200`, [req.user.orgId]),
}));
route(payrollRoutes, 'post', '/payroll/adjustments', { summary: 'Add a one-time change, for example to put right an earlier month', permission: 'payroll.read', status: 201,
  body: z.strictObject({ employeeId: z.uuid('Choose a person.'), period: month, kind: z.enum(['earning', 'deduction']), label: text(100), amount }) }, async (req, b) => transaction(async (tx) => {
  const e = await loadEmployee(tx, req.user, b.employeeId);
  notOwnPay(req.user, e.id);
  await assertOpen(tx, req.user.orgId, b.period);
  const j = await one(tx, 'INSERT INTO pay_adjustments (org_id, employee_id, period, kind, label, amount, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [req.user.orgId, e.id, b.period, b.kind, b.label, b.amount, req.user.id]);
  await audit(tx, req, 'adjustment.added', 'employee', e.id, { period: b.period, label: b.label });
  return j;
}));
route(payrollRoutes, 'delete', '/payroll/adjustments/:id', { summary: 'Remove a one-time change while the month is open', permission: 'payroll.read' }, async (req) => transaction(async (tx) => {
  const j = await one(tx, 'SELECT * FROM pay_adjustments WHERE id = $1 AND org_id = $2 FOR UPDATE', [req.params.id, req.user.orgId]);
  if (!j) throw notFound('Adjustment');
  notOwnPay(req.user, j.employee_id);
  await assertOpen(tx, req.user.orgId, j.period);
  await tx.query('DELETE FROM pay_adjustments WHERE id = $1', [j.id]);
  await audit(tx, req, 'adjustment.removed', 'employee', j.employee_id, { period: j.period, label: j.label });
}));
route(payrollRoutes, 'get', '/payroll/rules', { summary: 'Payroll rules', permission: 'payroll.read' }, async (req) => rulesOf(pool, req.user.orgId));
route(payrollRoutes, 'put', '/payroll/rules', { summary: 'Change the payroll rules (admin)', permission: 'payroll.approve', body: payrollRules }, async (req, b) => transaction(async (tx) => {
  await tx.query('UPDATE orgs SET payroll_rules = $2 WHERE id = $1', [req.user.orgId, JSON.stringify(b)]);
  await audit(tx, req, 'payroll.rules_changed', undefined, undefined, b);
  return b;
}));
