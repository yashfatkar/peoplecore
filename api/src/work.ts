import { Router } from 'express';
import { z } from 'zod';
import { can, canSee, mustDecideFor, visible, type User } from './access.js';
import { audit } from './audit.js';
import { many, one, pool, transaction, type Db } from './db.js';
import { AppError, conflict, forbidden, isoDate, notFound, page, paging, route, text } from './http.js';
import { queueEmail } from './jobs.js';
import { addDays, daysBetween, local, measure, moment, weekday, workDate, type Shift } from './time.js';

export const workRoutes = Router();
/** Leave longer than this also needs HR after the manager. */
export const HR_AFTER_DAYS = 5;

/**
 * Payroll and the data it reads must not change at the same moment. Changes share this lock with each other;
 * payroll approval takes it alone, so it waits for changes in progress and new ones wait for it.
 */
export const payrollLock = (tx: Db, orgId: string, alone = false) => tx.query(`SELECT pg_advisory_xact_lock${alone ? '' : '_shared'}(hashtext($1))`, [`payroll:${orgId}`]);
/** Refuses changes to a month whose payroll is approved. */
export async function assertOpen(tx: Db, orgId: string, from: string, to = from) {
  await payrollLock(tx, orgId);
  if (await one(tx, `SELECT 1 FROM payroll_runs WHERE org_id = $1 AND status = 'approved' AND period BETWEEN date_trunc('month', $2::date) AND $3::date`, [orgId, from, to]))
    throw conflict('MONTH_CLOSED', 'Payroll for this month is already approved, so it cannot change. Ask payroll for an adjustment next month.');
}

type Day = { shift?: Shift & { name: string }; holiday?: string; working: boolean };
/** The shift and holiday for every day in a range. Without a shift, Monday to Friday are working days. */
export async function calendar(db: Db, orgId: string, employeeId: string, from: string, to: string): Promise<Map<string, Day>> {
  const shifts = await many(db, `SELECT x.effective_from, s.name, s.start_time, s.end_time, s.break_minutes, s.weekdays FROM employee_shifts x JOIN shifts s ON s.id = x.shift_id WHERE x.employee_id = $1 AND x.effective_from <= $2 ORDER BY x.effective_from DESC`, [employeeId, to]);
  const holidays = new Map((await many(db, 'SELECT day, name FROM holidays WHERE org_id = $1 AND day BETWEEN $2 AND $3', [orgId, from, to])).map((h) => [h.day, h.name]));
  return new Map(daysBetween(from, to).map((d) => {
    const shift = shifts.find((s) => s.effective_from <= d), holiday = holidays.get(d);
    return [d, { shift, holiday, working: !holiday && (shift?.weekdays ?? [1, 2, 3, 4, 5]).includes(weekday(d)) }];
  }));
}

// ───────────── Attendance
const recordColumns = `a.id, a.work_date AS "workDate", a.clock_in AS "clockIn", a.clock_out AS "clockOut", a.worked_minutes AS "workedMinutes", a.late_minutes AS "lateMinutes", a.extra_minutes AS "extraMinutes", a.corrected`;
const openRecord = (db: Db, id: string) => one(db, `SELECT ${recordColumns} FROM attendance a WHERE a.employee_id = $1 AND a.clock_out IS NULL AND a.clock_in > now() - interval '16 hours' ORDER BY a.clock_in DESC LIMIT 1`, [id]);

async function today(db: Db, user: User, at = new Date()) {
  const date = local(at, user.timezone).date;
  // Yesterday's shift is checked first, because a night shift may still be running.
  const days = await calendar(db, user.orgId, user.id, addDays(date, -1), date);
  const yesterday = days.get(addDays(date, -1))!;
  const early = yesterday.working && workDate(at, user.timezone, yesterday.shift) < date;
  const day = early ? addDays(date, -1) : date;
  return { workDate: day, ...days.get(day)! };
}
route(workRoutes, 'get', '/attendance/today', { summary: 'Your shift and clock for now' }, async (req) => {
  const t = await today(pool, req.user);
  const record = (await openRecord(pool, req.user.id)) ?? (await one(pool, `SELECT ${recordColumns} FROM attendance a WHERE a.employee_id = $1 AND a.work_date = $2`, [req.user.id, t.workDate]));
  const leave = await one(pool, `SELECT l.amount FROM leave_days l JOIN leave_requests r ON r.id = l.request_id WHERE l.employee_id = $1 AND l.day = $2 AND r.status = 'approved'`, [req.user.id, t.workDate]);
  return { workDate: t.workDate, timezone: req.user.timezone, working: t.working, holiday: t.holiday ?? null, onLeave: Boolean(leave),
    shift: t.shift ? { name: t.shift.name, startTime: t.shift.start_time, endTime: t.shift.end_time } : null, record: record ?? null };
});
route(workRoutes, 'post', '/attendance/clock-in', { summary: 'Start work now', status: 201 }, async (req) => transaction(async (tx) => {
  if (await openRecord(tx, req.user.id)) throw conflict('ALREADY_IN', 'You are already clocked in.');
  const at = new Date(), t = await today(tx, req.user, at);
  await assertOpen(tx, req.user.orgId, t.workDate);
  const m = measure(t.workDate, req.user.timezone, t.shift, at, null, !t.working);
  const saved = await one(tx, `INSERT INTO attendance AS a (org_id, employee_id, work_date, clock_in, late_minutes) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (employee_id, work_date) DO NOTHING RETURNING ${recordColumns}`, [req.user.orgId, req.user.id, t.workDate, at, m.late]);
  if (!saved) throw conflict('ALREADY_WORKED', 'You already have a record for this day. Ask for a correction if it is wrong.');
  return saved;
}));
route(workRoutes, 'post', '/attendance/clock-out', { summary: 'Stop work now' }, async (req) => transaction(async (tx) => {
  const r = await one(tx, `SELECT * FROM attendance WHERE employee_id = $1 AND clock_out IS NULL AND clock_in > now() - interval '16 hours' ORDER BY clock_in DESC LIMIT 1 FOR UPDATE`, [req.user.id]);
  if (!r) throw conflict('NOT_IN', 'You are not clocked in. If you forgot to clock out before, ask for a correction.');
  const day = (await calendar(tx, req.user.orgId, req.user.id, r.work_date, r.work_date)).get(r.work_date)!;
  const at = new Date(Math.max(Date.now(), r.clock_in.getTime() + 1000));
  const m = measure(r.work_date, req.user.timezone, day.shift, r.clock_in, at, !day.working);
  return one(tx, `UPDATE attendance a SET clock_out = $2, worked_minutes = $3, extra_minutes = $4 WHERE id = $1 RETURNING ${recordColumns}`, [r.id, at, m.worked, m.extra]);
}));
route(workRoutes, 'get', '/attendance', { summary: 'Attendance records of one person or everyone you may see (from, to, employeeId)' }, async (req) => {
  const p = paging(req), q = z.object({ from: isoDate.optional(), to: isoDate.optional(), employeeId: z.uuid().optional() }).parse(req.query);
  const params: unknown[] = [];
  const where = `${visible(req.user, 'e', params)} AND ($${params.push(q.employeeId ?? null)}::uuid IS NULL OR e.id = $${params.length}) AND a.work_date BETWEEN $${params.push(q.from ?? '2000-01-01')} AND $${params.push(q.to ?? '2100-01-01')} AND e.name ILIKE $${params.push(p.like)}`;
  const from = `FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE ${where}`;
  const total = (await one(pool, `SELECT count(*) AS n ${from}`, params)).n;
  return page(p, await many(pool, `SELECT ${recordColumns}, e.name AS employee, e.timezone ${from} ORDER BY a.work_date DESC, e.name LIMIT $${params.push(p.pageSize)} OFFSET $${params.push(p.offset)}`, params), total);
});
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time such as 09:30.');
route(workRoutes, 'post', '/attendance/corrections', { summary: 'Ask to correct a day. Local times; a clock-out at or before the clock-in means the next day', status: 201,
  body: z.strictObject({ workDate: isoDate, clockIn: clock, clockOut: clock, reason: text(500) }) }, async (req, b) => transaction(async (tx) => {
  const u = req.user;
  const start = moment(b.workDate, b.clockIn, u.timezone), end = moment(b.clockOut <= b.clockIn ? addDays(b.workDate, 1) : b.workDate, b.clockOut, u.timezone);
  const wrong = (field: string, message: string) => new AppError(400, 'INVALID_INPUT', message, [{ field, message }]);
  if (end.getTime() > Date.now()) throw wrong('clockOut', 'This time is still in the future.');
  if (end.getTime() - start.getTime() > 16 * 3600_000) throw wrong('clockOut', 'One day can have at most 16 hours.');
  const me = await one(tx, 'SELECT joined_on FROM employees WHERE id = $1', [u.id]);
  if (b.workDate < me.joined_on) throw wrong('workDate', 'This is before your first day.');
  await assertOpen(tx, u.orgId, b.workDate);
  const c = await one(tx, 'INSERT INTO attendance_corrections (org_id, employee_id, work_date, clock_in, clock_out, reason) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, status', [u.orgId, u.id, b.workDate, start, end, b.reason]);
  await audit(tx, req, 'correction.asked', 'employee', u.id, { workDate: b.workDate });
  return c;
}));
const decision = z.strictObject({ approve: z.boolean(), note: z.string().trim().max(500).default('') });
route(workRoutes, 'post', '/attendance/corrections/:id/decision', { summary: 'Approve or reject a correction', permission: 'approval.decide', body: decision }, async (req, b) => transaction(async (tx) => {
  await payrollLock(tx, req.user.orgId);
  const c = await one(tx, `SELECT c.*, e.name, e.email, e.timezone FROM attendance_corrections c JOIN employees e ON e.id = c.employee_id WHERE c.id = $1 AND c.org_id = $2 FOR UPDATE OF c`, [req.params.id, req.user.orgId]);
  if (!c) throw notFound('Correction');
  await mustDecideFor(tx, req.user, c.employee_id);
  if (c.status !== 'pending') throw conflict('ALREADY_DECIDED', `This correction is already ${c.status}.`);
  if (b.approve) {
    await assertOpen(tx, req.user.orgId, c.work_date);
    const day = (await calendar(tx, req.user.orgId, c.employee_id, c.work_date, c.work_date)).get(c.work_date)!;
    const m = measure(c.work_date, c.timezone, day.shift, c.clock_in, c.clock_out, !day.working);
    await tx.query(`INSERT INTO attendance (org_id, employee_id, work_date, clock_in, clock_out, worked_minutes, late_minutes, extra_minutes, corrected) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
      ON CONFLICT (employee_id, work_date) DO UPDATE SET clock_in = excluded.clock_in, clock_out = excluded.clock_out, worked_minutes = excluded.worked_minutes, late_minutes = excluded.late_minutes, extra_minutes = excluded.extra_minutes, corrected = true`,
      [req.user.orgId, c.employee_id, c.work_date, c.clock_in, c.clock_out, m.worked, m.late, m.extra]);
  }
  const status = b.approve ? 'approved' : 'rejected';
  await tx.query('UPDATE attendance_corrections SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1', [c.id, status, req.user.id]);
  await queueEmail(tx, req.user.orgId, c, `Attendance correction ${status}`, `Your correction for ${c.work_date} was ${status} by ${req.user.name}. ${b.note}`.trim(), `correction:${c.id}`);
  await audit(tx, req, `correction.${status}`, 'employee', c.employee_id, { workDate: c.work_date });
  return { status };
}));

// ───────────── Leave
/** Makes this year's balance the first time it is needed. */
async function ensureBalances(db: Db, orgId: string, employeeId: string, year: number) {
  await db.query(`INSERT INTO leave_balances (org_id, employee_id, leave_type_id, year, allowed) SELECT org_id, $2, id, $3, days_per_year FROM leave_types WHERE org_id = $1 AND days_per_year IS NOT NULL ON CONFLICT DO NOTHING`, [orgId, employeeId, year]);
}
export const balancesOf = async (db: Db, user: User, year: number) => {
  await ensureBalances(db, user.orgId, user.id, year);
  return many(db, `SELECT t.id, t.name, t.paid, b.allowed, coalesce(b.used, 0) AS used, coalesce(b.pending, 0) AS pending, b.allowed - b.used - b.pending AS "left" FROM leave_types t LEFT JOIN leave_balances b ON b.leave_type_id = t.id AND b.employee_id = $2 AND b.year = $3 WHERE t.org_id = $1 ORDER BY t.paid DESC, t.name`, [user.orgId, user.id, year]);
};
route(workRoutes, 'get', '/leave/balances', { summary: 'Your leave balance for a year' }, async (req) => {
  const year = z.coerce.number().int().min(2000).max(2100).default(Number(local(new Date(), req.user.timezone).date.slice(0, 4))).parse(req.query.year);
  return { year, data: await balancesOf(pool, req.user, year) };
});
const leaveBody = z.strictObject({ leaveTypeId: z.uuid('Choose a type of leave.'), startDate: isoDate, endDate: isoDate, halfDay: z.boolean().default(false), reason: z.string().trim().max(500).default('') });
/** Working days in the range: weekends (by shift) and holidays are not counted. */
async function countDays(db: Db, user: User, b: z.infer<typeof leaveBody>) {
  const wrong = (field: string, message: string) => new AppError(400, 'INVALID_INPUT', message, [{ field, message }]);
  if (b.endDate < b.startDate) throw wrong('endDate', 'The last day cannot be before the first day.');
  if (addDays(b.startDate, 92) < b.endDate) throw wrong('endDate', 'One request can cover at most 3 months.');
  if (b.halfDay && b.startDate !== b.endDate) throw wrong('halfDay', 'A half day must start and end on the same day.');
  const me = await one(db, 'SELECT joined_on, last_day FROM employees WHERE id = $1', [user.id]);
  if (b.startDate < me.joined_on) throw wrong('startDate', 'This is before your first day.');
  if (me.last_day && b.endDate > me.last_day) throw wrong('endDate', 'This is after your last working day.');
  const days = [...(await calendar(db, user.orgId, user.id, b.startDate, b.endDate))].filter(([, d]) => d.working).map(([d]) => d);
  if (!days.length) throw wrong('startDate', 'There is no working day in these dates.');
  return days;
}
/** Adds to (or takes from) the balance of each year. The database refuses a balance below zero. */
async function moveBalance(tx: Db, employeeId: string, typeId: string, requestId: string, used: number, pending: number) {
  await tx.query(`UPDATE leave_balances b SET used = b.used + $4 * d.n, pending = b.pending + $5 * d.n FROM (SELECT extract(year FROM day)::int AS year, sum(amount) AS n FROM leave_days WHERE request_id = $3 GROUP BY 1) d
    WHERE b.employee_id = $1 AND b.leave_type_id = $2 AND b.year = d.year`, [employeeId, typeId, requestId, used, pending]);
}
/** Who is asked at this step of the approval chain. */
const approverFor = (db: Db, orgId: string, employeeId: string, step: string) => one(db, step === 'manager'
  ? 'SELECT m.id, m.name, m.email FROM employees e JOIN employees m ON m.id = e.manager_id WHERE e.id = $2 AND e.org_id = $1'
  : `SELECT id, name, email FROM employees WHERE org_id = $1 AND id <> $2 AND role IN ('hr','admin') AND status <> 'left' ORDER BY role DESC, code LIMIT 1`, [orgId, employeeId]);

route(workRoutes, 'post', '/leave/requests', { summary: 'Ask for leave', status: 201, body: leaveBody }, async (req, b) => transaction(async (tx) => {
  const u = req.user;
  await tx.query('SELECT 1 FROM employees WHERE id = $1 FOR UPDATE', [u.id]);
  const type = await one(tx, 'SELECT id, name FROM leave_types WHERE id = $1 AND org_id = $2', [b.leaveTypeId, u.orgId]);
  if (!type) throw notFound('Type of leave');
  const days = await countDays(tx, u, b);
  await assertOpen(tx, u.orgId, b.startDate, b.endDate);
  for (const year of new Set(days.map((d) => Number(d.slice(0, 4))))) await ensureBalances(tx, u.orgId, u.id, year);
  const total = b.halfDay ? 0.5 : days.length;
  const steps = !u.managerId ? ['hr'] : total > HR_AFTER_DAYS ? ['manager', 'hr'] : ['manager'];
  const r = await one(tx, `INSERT INTO leave_requests (org_id, employee_id, leave_type_id, start_date, end_date, days, reason, steps) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, days, status, steps`, [u.orgId, u.id, type.id, b.startDate, b.endDate, total, b.reason, steps]);
  await tx.query('INSERT INTO leave_days (employee_id, day, request_id, amount) SELECT $1, d, $2, $3 FROM unnest($4::date[]) d', [u.id, r.id, b.halfDay ? 0.5 : 1, days]);
  await moveBalance(tx, u.id, type.id, r.id, 0, 1);
  const to = await approverFor(tx, u.orgId, u.id, steps[0]);
  if (to) await queueEmail(tx, u.orgId, to, `Leave request from ${u.name}`, `${u.name} asks for ${total} day(s) from ${b.startDate} to ${b.endDate}. Please open Approvals.`, `leave:${r.id}:1`);
  await audit(tx, req, 'leave.asked', 'leave', r.id, { days: total });
  return r;
}));
route(workRoutes, 'get', '/leave/requests', { summary: 'Your leave requests' }, async (req) => {
  const p = paging(req);
  return page(p, await many(pool, `SELECT r.id, t.name AS type, r.start_date AS "startDate", r.end_date AS "endDate", r.days, r.status, r.steps, r.step, r.reason,
      (SELECT string_agg(d.note, ' ' ORDER BY d.step) FROM leave_decisions d WHERE d.request_id = r.id AND d.note <> '') AS note
    FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.employee_id = $1 ORDER BY r.start_date DESC, r.id LIMIT $2 OFFSET $3`, [req.user.id, p.pageSize, p.offset]),
    (await one(pool, 'SELECT count(*) AS n FROM leave_requests WHERE employee_id = $1', [req.user.id])).n);
});
async function giveBack(tx: Db, r: any) {
  await moveBalance(tx, r.employee_id, r.leave_type_id, r.id, r.status === 'approved' ? -1 : 0, r.status === 'pending' ? -1 : 0);
  await tx.query('DELETE FROM leave_days WHERE request_id = $1', [r.id]);
}
route(workRoutes, 'post', '/leave/requests/:id/cancel', { summary: 'Cancel your own leave before it starts; the days come back' }, async (req) => transaction(async (tx) => {
  await payrollLock(tx, req.user.orgId);
  const r = await one(tx, 'SELECT * FROM leave_requests WHERE id = $1 AND employee_id = $2 FOR UPDATE', [req.params.id, req.user.id]);
  if (!r) throw notFound('Leave request');
  if (r.status === 'cancelled') return { status: 'cancelled' };
  if (r.status === 'rejected') throw conflict('ALREADY_DECIDED', 'This request was rejected.');
  if (r.status === 'approved' && r.start_date <= local(new Date(), req.user.timezone).date) throw conflict('ALREADY_STARTED', 'This leave has started. Talk to HR.');
  await giveBack(tx, r);
  await tx.query(`UPDATE leave_requests SET status = 'cancelled' WHERE id = $1`, [r.id]);
  await audit(tx, req, 'leave.cancelled', 'leave', r.id);
  return { status: 'cancelled' };
}));
/** At the manager step any manager above the person may decide. The HR step needs HR, and a second pair of eyes. */
async function mayDecideLeave(db: Db, user: User, r: any) {
  if (r.steps[r.step - 1] === 'hr' && !['hr', 'admin'].includes(user.role)) return false;
  if (r.employee_id === user.id || !(await canSee(db, user, r.employee_id, false))) return false;
  return !(await one(db, 'SELECT 1 FROM leave_decisions WHERE request_id = $1 AND approver_id = $2', [r.id, user.id]));
}
route(workRoutes, 'post', '/leave/requests/:id/decision', { summary: 'Approve or reject the current step of a leave request', permission: 'approval.decide', body: decision }, async (req, b) => transaction(async (tx) => {
  await payrollLock(tx, req.user.orgId);
  const r = await one(tx, `SELECT r.*, e.name, e.email FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.id = $1 AND r.org_id = $2 FOR UPDATE OF r`, [req.params.id, req.user.orgId]);
  if (!r) throw notFound('Leave request');
  if (r.status !== 'pending') throw conflict('ALREADY_DECIDED', `This request is already ${r.status}.`);
  if (!(await mayDecideLeave(tx, req.user, r))) throw forbidden();
  if (b.approve) await assertOpen(tx, req.user.orgId, r.start_date, r.end_date);
  await tx.query('INSERT INTO leave_decisions (request_id, step, approver_id, approved, note) VALUES ($1,$2,$3,$4,$5)', [r.id, r.step, req.user.id, b.approve, b.note]);
  const more = b.approve && r.step < r.steps.length;
  const status = more ? 'pending' : b.approve ? 'approved' : 'rejected';
  if (more) {
    const to = await approverFor(tx, req.user.orgId, r.employee_id, r.steps[r.step]);
    if (to) await queueEmail(tx, req.user.orgId, to, `Leave request from ${r.name}`, `${r.name} asks for ${r.days} days from ${r.start_date}. The manager agreed. Please open Approvals.`, `leave:${r.id}:${r.step + 1}`);
  } else {
    if (b.approve) await moveBalance(tx, r.employee_id, r.leave_type_id, r.id, 1, -1);
    else await giveBack(tx, r);
    await queueEmail(tx, req.user.orgId, r, `Leave ${status}`, `Your leave from ${r.start_date} to ${r.end_date} was ${status}. ${b.note}`.trim(), `leave:${r.id}:result`);
  }
  await tx.query('UPDATE leave_requests SET status = $2, step = step + $3 WHERE id = $1', [r.id, status, more ? 1 : 0]);
  await audit(tx, req, more ? 'leave.step_approved' : `leave.${status}`, 'leave', r.id, { step: r.step });
  return { status, step: r.step + (more ? 1 : 0) };
}));
export async function waitingFor(db: Db, user: User) {
  if (!can(user, 'approval.decide')) return { leave: [], corrections: [] };
  const p1: unknown[] = [], p2: unknown[] = [];
  const leave = await many(db, `SELECT r.id, r.employee_id, r.steps, r.step, e.name AS employee, t.name AS type, r.start_date AS "startDate", r.end_date AS "endDate", r.days, r.reason, b.allowed - b.used - b.pending AS "leftAfter"
    FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.leave_type_id LEFT JOIN leave_balances b ON b.employee_id = e.id AND b.leave_type_id = t.id AND b.year = extract(year FROM r.start_date)
    WHERE r.status = 'pending' AND ${visible(user, 'e', p1, false)} ORDER BY r.start_date LIMIT 200`, p1);
  const mine = [];
  for (const { employee_id, steps, step, ...r } of leave) if (await mayDecideLeave(db, user, { id: r.id, employee_id, steps, step })) mine.push({ ...r, stepName: steps[step - 1], stepsLeft: steps.length - step });
  const corrections = await many(db, `SELECT c.id, e.name AS employee, e.timezone, c.work_date AS "workDate", c.clock_in AS "clockIn", c.clock_out AS "clockOut", c.reason, a.clock_in AS "oldIn", a.clock_out AS "oldOut"
    FROM attendance_corrections c JOIN employees e ON e.id = c.employee_id LEFT JOIN attendance a ON a.employee_id = c.employee_id AND a.work_date = c.work_date WHERE c.status = 'pending' AND ${visible(user, 'e', p2, false)} ORDER BY c.work_date LIMIT 200`, p2);
  return { leave: mine, corrections };
}
route(workRoutes, 'get', '/approvals', { summary: 'Leave and corrections waiting for your decision', permission: 'approval.decide' }, async (req) => waitingFor(pool, req.user));

const esc = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
route(workRoutes, 'get', '/leave/calendar.ics', { summary: 'Approved leave (yours and your team\'s) and holidays as a calendar file' }, async (req, _b, res) => {
  const params: unknown[] = [];
  const rows = await many(pool, `SELECT r.id, e.name, r.start_date, r.end_date FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.status = 'approved' AND r.end_date > now() - interval '60 days' AND ${visible(req.user, 'e', params)} LIMIT 2000`, params);
  const holidays = await many(pool, `SELECT day, name FROM holidays WHERE org_id = $1 AND day > now() - interval '60 days'`, [req.user.orgId]);
  const plain = (d: string) => d.replaceAll('-', ''), stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  // The type of leave is left out on purpose: a calendar is often shared.
  const event = (id: string, title: string, from: string, to: string) => ['BEGIN:VEVENT', `UID:${id}@peoplecore`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${plain(from)}`, `DTEND;VALUE=DATE:${plain(addDays(to, 1))}`, `SUMMARY:${esc(title)}`, 'END:VEVENT'];
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PeopleCore//EN', ...rows.flatMap((r) => event(r.id, `${r.name} is away`, r.start_date, r.end_date)), ...holidays.flatMap((h) => event(`holiday-${h.day}`, h.name, h.day, h.day)), 'END:VCALENDAR', ''];
  res.attachment('peoplecore-calendar.ics').type('text/calendar').send(lines.join('\r\n'));
});
