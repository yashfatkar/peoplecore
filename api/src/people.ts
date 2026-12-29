import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { can, canSee, loadEmployee, roles, visible, type User } from './access.js';
import { audit } from './audit.js';
import { hashPassword } from './auth.js';
import { config } from './config.js';
import { many, one, pool, transaction, type Db } from './db.js';
import { AppError, conflict, forbidden, isoDate, notFound, page, paging, route, text } from './http.js';
import { queueEmail } from './jobs.js';
import { isTimeZone, local } from './time.js';

export const peopleRoutes = Router();
const phone = z.string().trim().regex(/^(\+?[\d\s()-]{8,20})?$/, 'Enter a phone number with 8 to 15 digits.').transform((v) => v || null);
const link = z.uuid('Choose one from the list.').nullable();

const onboarding = ['Sign the contract', 'Upload identity document', 'Set up salary with payroll', 'Give laptop and access card', 'Meet the manager', 'Read the company policies'];
const offboarding = ['Hand over work', 'Return laptop and access card', 'Settle leave and last pay with payroll', 'Exit talk with HR'];
const addTasks = (tx: Db, orgId: string, id: string, kind: 'onboarding' | 'offboarding') =>
  tx.query(`INSERT INTO lifecycle_tasks (org_id, employee_id, kind, title, position) SELECT $1, $2, $3, t, i FROM unnest($4::text[]) WITH ORDINALITY AS x(t, i) ON CONFLICT DO NOTHING`,
    [orgId, id, kind, kind === 'onboarding' ? onboarding : offboarding]);

// ───────────── Directory
route(peopleRoutes, 'get', '/employees', { summary: 'Employee directory: names and jobs only, open to everyone in the company' }, async (req) => {
  const p = paging(req);
  const department = z.uuid().optional().parse(req.query.department || undefined);
  const where = `e.org_id = $1 AND (e.name ILIKE $2 OR e.title ILIKE $2 OR e.code ILIKE $2) AND ($3::uuid IS NULL OR e.department_id = $3) AND (e.status <> 'left' OR $4)`;
  const params = [req.user.orgId, p.like, department ?? null, can(req.user, 'people.manage')];
  return page(p, await many(pool, `SELECT e.id, e.code, e.name, e.title, e.email, e.role, d.name AS department, m.name AS manager, e.manager_id AS "managerId", CASE WHEN $4 THEN e.status END AS status
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = e.manager_id WHERE ${where} ORDER BY e.name, e.id LIMIT $5 OFFSET $6`, [...params, p.pageSize, p.offset]),
    (await one(pool, `SELECT count(*) AS n FROM employees e WHERE ${where}`, params)).n);
});
route(peopleRoutes, 'get', '/organization', { summary: 'Who reports to whom' }, async (req) => ({
  data: await many(pool, `SELECT e.id, e.name, e.title, e.manager_id AS "managerId", d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.org_id = $1 AND e.status <> 'left' ORDER BY e.name`, [req.user.orgId]),
}));
route(peopleRoutes, 'get', '/employees/:id', { summary: 'One person. Contact and work details only for the person, their managers and HR' }, async (req) => {
  const e = await loadEmployee(pool, req.user, req.params.id as string);
  const inside = await canSee(pool, req.user, e.id);
  if (e.status === 'left' && !inside) throw notFound('Person');
  const names = await one(pool, `SELECT d.name AS department, m.name AS manager FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = e.manager_id WHERE e.id = $1`, [e.id]);
  const open = { id: e.id, code: e.code, name: e.name, title: e.title, email: e.email, role: e.role, managerId: e.manager_id, departmentId: e.department_id, ...names, inside };
  if (!inside) return open;
  const shift = await one(pool, `SELECT s.name FROM employee_shifts x JOIN shifts s ON s.id = x.shift_id WHERE x.employee_id = $1 ORDER BY x.effective_from <= $2 DESC, x.effective_from DESC LIMIT 1`, [e.id, local(new Date(), e.timezone).date]);
  const tasks = await many(pool, `SELECT t.id, t.kind, t.title, t.done_at AS "doneAt", d.name AS "doneBy" FROM lifecycle_tasks t LEFT JOIN employees d ON d.id = t.done_by WHERE t.employee_id = $1 ORDER BY t.kind DESC, t.position`, [e.id]);
  return { ...open, phone: e.phone, timezone: e.timezone, joinedOn: e.joined_on, lastDay: e.last_day, status: e.status, version: e.version, shift: shift?.name ?? null, tasks };
});
route(peopleRoutes, 'patch', '/me', { summary: 'Change your own phone number', body: z.strictObject({ phone }) }, async (req, b) => {
  await pool.query('UPDATE employees SET phone = $2, version = version + 1 WHERE id = $1', [req.user.id, b.phone]);
  return { saved: true };
});

/** The company row is locked while the reporting tree changes, so two edits together cannot create a loop. */
const lockTree = (tx: Db, orgId: string) => tx.query('SELECT 1 FROM orgs WHERE id = $1 FOR UPDATE', [orgId]);
async function checkManager(tx: Db, user: User, managerId: string | null, employeeId?: string) {
  if (!managerId) return;
  const m = await one(tx, `SELECT 1 FROM employees WHERE id = $1 AND org_id = $2 AND role IN ('manager','hr','admin') AND status IN ('active','onboarding')`, [managerId, user.orgId]);
  if (!m) throw new AppError(400, 'INVALID_INPUT', 'Choose an active manager.', [{ field: 'managerId', message: 'Choose an active manager.' }]);
  if (!employeeId) return;
  const loop = await one(tx, `WITH RECURSIVE up AS (SELECT id, manager_id FROM employees WHERE id = $1 UNION SELECT e.id, e.manager_id FROM employees e JOIN up ON e.id = up.manager_id) SELECT 1 FROM up WHERE id = $2`, [managerId, employeeId]);
  if (loop) throw conflict('MANAGER_LOOP', 'This manager already reports to this person.');
}
const person = {
  name: text(), title: text(), phone: phone.default(null), departmentId: link.default(null), managerId: link.default(null),
  timezone: z.string().refine(isTimeZone, 'Use a time zone such as Asia/Kolkata.').default('Asia/Kolkata'), role: z.enum(roles).default('employee'),
};
route(peopleRoutes, 'post', '/employees', { summary: 'Add a person; their first password is shown once', permission: 'people.manage', status: 201,
  body: z.strictObject({ ...person, email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.')), joinedOn: isoDate, shiftId: z.uuid('Choose a shift.') }) }, async (req, b) => {
  if (b.role !== 'employee' && !can(req.user, 'role.manage')) throw new AppError(403, 'FORBIDDEN', 'Only an admin can give a role other than Employee.');
  const password = randomBytes(9).toString('base64url');
  const hash = await hashPassword(password);
  return transaction(async (tx) => {
    await lockTree(tx, req.user.orgId);
    await checkManager(tx, req.user, b.managerId);
    const { n } = await one(tx, `SELECT coalesce(max(substring(code FROM 2)::int), 0) + 1 AS n FROM employees WHERE org_id = $1`, [req.user.orgId]);
    const e = await one(tx, `INSERT INTO employees (org_id, code, name, email, password_hash, role, title, phone, department_id, manager_id, timezone, joined_on, bank_account)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id, code, name`,
      [req.user.orgId, `E${String(n).padStart(3, '0')}`, b.name, b.email, hash, b.role, b.title, b.phone, b.departmentId, b.managerId, b.timezone, b.joinedOn, `TEST${String(n).padStart(8, '0')}`]);
    await tx.query('INSERT INTO employee_shifts (org_id, employee_id, shift_id, effective_from) VALUES ($1,$2,$3,$4)', [req.user.orgId, e.id, b.shiftId, b.joinedOn]);
    await addTasks(tx, req.user.orgId, e.id, 'onboarding');
    await queueEmail(tx, req.user.orgId, b, 'Welcome', `Your account is ready. HR will give you your first password. Your first day is ${b.joinedOn}.`, `welcome:${e.id}`);
    await audit(tx, req, 'employee.added', 'employee', e.id, { code: e.code, role: b.role });
    return { ...e, firstPassword: password };
  });
});
/** Loads a person for an HR change. HR cannot change their own job record or an admin's. */
async function forChange(tx: Db, user: User, id: string) {
  const e = await loadEmployee(tx, user, id, true);
  if (e.id === user.id || (e.role === 'admin' && user.role !== 'admin')) throw forbidden();
  return e;
}
route(peopleRoutes, 'patch', '/employees/:id', { summary: 'Change a person; send the version you read', permission: 'people.manage',
  body: z.strictObject({ version: z.number().int(), name: text(), title: text(), departmentId: link, managerId: link, role: z.enum(roles) }).partial().required({ version: true }) }, async (req, b) =>
  transaction(async (tx) => {
    await lockTree(tx, req.user.orgId);
    const e = await forChange(tx, req.user, req.params.id as string);
    if (e.version !== b.version) throw conflict('CHANGED', 'Someone else changed this record. Reload the page and try again.');
    if (b.role && b.role !== e.role) {
      if (!can(req.user, 'role.manage')) throw new AppError(403, 'FORBIDDEN', 'Only an admin can change roles.');
      if (['employee', 'payroll'].includes(b.role) && (await one(tx, `SELECT 1 FROM employees WHERE manager_id = $1 AND status <> 'left'`, [e.id]))) throw conflict('HAS_TEAM', 'This person still has a team. Move the team to another manager first.');
    }
    if (b.managerId) await checkManager(tx, req.user, b.managerId, e.id);
    const next = { name: e.name, title: e.title, departmentId: e.department_id, managerId: e.manager_id, role: e.role, ...b };
    await tx.query('UPDATE employees SET name = $2, title = $3, department_id = $4, manager_id = $5, role = $6, version = version + 1 WHERE id = $1', [e.id, next.name, next.title, next.departmentId, next.managerId, next.role]);
    await audit(tx, req, 'employee.changed', 'employee', e.id, { fields: Object.keys(b).filter((k) => k !== 'version'), ...(b.role && { role: b.role }) });
    return { id: e.id, version: e.version + 1 };
  }));

// ───────────── Joining and leaving
route(peopleRoutes, 'post', '/tasks/:id/done', { summary: 'Tick or untick a joining or leaving task', permission: 'people.manage', body: z.strictObject({ done: z.boolean() }) }, async (req, b) =>
  transaction(async (tx) => {
    const t = await one(tx, `UPDATE lifecycle_tasks SET done_at = CASE WHEN $3 THEN now() END, done_by = CASE WHEN $3 THEN $4::uuid END WHERE id = $1 AND org_id = $2 RETURNING employee_id, kind, title`, [req.params.id, req.user.orgId, b.done, req.user.id]);
    if (!t) throw notFound('Task');
    if (t.kind === 'onboarding' && !(await one(tx, `SELECT 1 FROM lifecycle_tasks WHERE employee_id = $1 AND kind = 'onboarding' AND done_at IS NULL`, [t.employee_id])))
      await tx.query(`UPDATE employees SET status = 'active', version = version + 1 WHERE id = $1 AND status = 'onboarding'`, [t.employee_id]);
    await audit(tx, req, b.done ? 'task.done' : 'task.reopened', 'employee', t.employee_id, { task: t.title });
    return { saved: true };
  }));
route(peopleRoutes, 'post', '/employees/:id/leaving', { summary: 'Start offboarding with a last working day', permission: 'people.manage', body: z.strictObject({ lastDay: isoDate }) }, async (req, b) =>
  transaction(async (tx) => {
    const e = await forChange(tx, req.user, req.params.id as string);
    if (e.status === 'left') throw conflict('ALREADY_LEFT', 'This person has already left.');
    if (b.lastDay < e.joined_on) throw new AppError(400, 'INVALID_INPUT', 'The last day cannot be before the first day.', [{ field: 'lastDay', message: 'The last day cannot be before the first day.' }]);
    if (await one(tx, `SELECT 1 FROM payroll_runs WHERE org_id = $1 AND status = 'approved' AND period >= date_trunc('month', $2::date)`, [req.user.orgId, b.lastDay])) throw conflict('MONTH_CLOSED', 'Payroll for that month is already approved. Choose a later day.');
    await tx.query(`UPDATE employees SET status = 'leaving', last_day = $2, version = version + 1 WHERE id = $1`, [e.id, b.lastDay]);
    await addTasks(tx, req.user.orgId, e.id, 'offboarding');
    await audit(tx, req, 'employee.leaving', 'employee', e.id, { lastDay: b.lastDay });
    return { status: 'leaving' };
  }));
route(peopleRoutes, 'post', '/employees/:id/left', { summary: 'Finish offboarding: closes the account at once', permission: 'people.manage' }, async (req) =>
  transaction(async (tx) => {
    await lockTree(tx, req.user.orgId);
    const e = await forChange(tx, req.user, req.params.id as string);
    if (e.status !== 'leaving') throw conflict('NOT_LEAVING', 'Start offboarding first.');
    if (e.last_day > local(new Date(), e.timezone).date) throw conflict('TOO_EARLY', `The last working day is ${e.last_day}.`);
    if (await one(tx, `SELECT 1 FROM lifecycle_tasks WHERE employee_id = $1 AND kind = 'offboarding' AND done_at IS NULL`, [e.id])) throw conflict('TASKS_OPEN', 'Finish every leaving task first.');
    if (await one(tx, `SELECT 1 FROM employees WHERE manager_id = $1 AND status <> 'left'`, [e.id])) throw conflict('HAS_TEAM', 'This person still has a team. Move the team to another manager first.');
    await tx.query(`UPDATE employees SET status = 'left', version = version + 1 WHERE id = $1`, [e.id]);
    await tx.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [e.id]);
    await audit(tx, req, 'employee.left', 'employee', e.id);
    return { status: 'left' };
  }));

// ───────────── Company settings
route(peopleRoutes, 'get', '/departments', { summary: 'Departments' }, async (req) => ({ data: await many(pool, 'SELECT id, name FROM departments WHERE org_id = $1 ORDER BY name', [req.user.orgId]) }));
route(peopleRoutes, 'post', '/departments', { summary: 'Add a department', permission: 'people.manage', status: 201, body: z.strictObject({ name: text(100) }) }, async (req, b) => transaction(async (tx) => {
  const d = await one(tx, 'INSERT INTO departments (org_id, name) VALUES ($1,$2) RETURNING id, name', [req.user.orgId, b.name]);
  await audit(tx, req, 'department.added', 'department', d.id, b);
  return d;
}));
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 09:30.');
route(peopleRoutes, 'get', '/shifts', { summary: 'Shifts' }, async (req) => ({
  data: await many(pool, `SELECT id, name, start_time AS "startTime", end_time AS "endTime", break_minutes AS "breakMinutes", weekdays FROM shifts WHERE org_id = $1 ORDER BY start_time, name`, [req.user.orgId]),
}));
route(peopleRoutes, 'post', '/shifts', { summary: 'Add a shift; an end at or before the start means it ends the next day', permission: 'people.manage', status: 201,
  body: z.strictObject({ name: text(100), startTime: time, endTime: time, breakMinutes: z.number().int().min(0).max(180), weekdays: z.array(z.number().int().min(1).max(7)).min(1, 'Choose at least one day.').max(7).transform((d) => [...new Set(d)].sort()) })
    .refine((s) => s.startTime !== s.endTime, { path: ['endTime'], message: 'The end cannot be the same as the start.' }) }, async (req, b) => transaction(async (tx) => {
  const s = await one(tx, 'INSERT INTO shifts (org_id, name, start_time, end_time, break_minutes, weekdays) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, name', [req.user.orgId, b.name, b.startTime, b.endTime, b.breakMinutes, b.weekdays]);
  await audit(tx, req, 'shift.added', 'shift', s.id, b);
  return s;
}));
route(peopleRoutes, 'put', '/employees/:id/shift', { summary: 'Give a person a shift from today or a later date', permission: 'people.manage', body: z.strictObject({ shiftId: z.uuid('Choose a shift.'), from: isoDate }) }, async (req, b) => transaction(async (tx) => {
  const e = await forChange(tx, req.user, req.params.id as string);
  if (b.from < local(new Date(), e.timezone).date) throw new AppError(400, 'INVALID_INPUT', 'Choose today or a later date.', [{ field: 'from', message: 'Choose today or a later date.' }]);
  await tx.query('INSERT INTO employee_shifts (org_id, employee_id, shift_id, effective_from) VALUES ($1,$2,$3,$4) ON CONFLICT (employee_id, effective_from) DO UPDATE SET shift_id = excluded.shift_id', [req.user.orgId, e.id, b.shiftId, b.from]);
  await audit(tx, req, 'shift.assigned', 'employee', e.id, b);
  return { saved: true };
}));
route(peopleRoutes, 'get', '/holidays', { summary: 'Holidays from last year onwards' }, async (req) => ({ data: await many(pool, `SELECT day, name FROM holidays WHERE org_id = $1 AND day >= date_trunc('year', now()) - interval '1 year' ORDER BY day`, [req.user.orgId]) }));
route(peopleRoutes, 'post', '/holidays', { summary: 'Add a coming holiday', permission: 'people.manage', status: 201, body: z.strictObject({ day: isoDate, name: text(100) }) }, async (req, b) => transaction(async (tx) => {
  if (b.day <= local(new Date(), req.user.timezone).date) throw new AppError(400, 'INVALID_INPUT', 'Choose a day in the future.', [{ field: 'day', message: 'Choose a day in the future.' }]);
  await tx.query('INSERT INTO holidays (org_id, day, name) VALUES ($1,$2,$3)', [req.user.orgId, b.day, b.name]);
  await audit(tx, req, 'holiday.added', undefined, undefined, b);
  return b;
}));

// ───────────── Documents (encrypted) and company policies
const key = createHash('sha256').update(config.documentKey).digest();
/** The document's ID is part of the seal, so one person's file cannot be swapped for another's in the database. */
export function seal(id: string, content: Buffer) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(id));
  const data = Buffer.concat([c.update(content), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}
export function unseal(id: string, sealed: Buffer) {
  const d = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12)).setAAD(Buffer.from(id)).setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
}
/** The type is read from the file itself, not from its name. */
function typeOf(c: Buffer) {
  if (c.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (c.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (c.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  throw new AppError(400, 'WRONG_FILE', 'Choose a PDF, PNG or JPG file.', [{ field: 'content', message: 'Choose a PDF, PNG or JPG file.' }]);
}
const canOpenFiles = (user: User, employeeId: string) => employeeId === user.id || can(user, 'document.manage');
route(peopleRoutes, 'get', '/employees/:id/documents', { summary: 'A person\'s documents (the person and HR only)' }, async (req) => {
  const e = await loadEmployee(pool, req.user, req.params.id as string);
  if (!canOpenFiles(req.user, e.id)) throw forbidden();
  return { data: await many(pool, `SELECT id, name, category, size, created_at AS "createdAt" FROM documents WHERE employee_id = $1 ORDER BY created_at DESC`, [e.id]) };
});
route(peopleRoutes, 'post', '/employees/:id/documents', { summary: 'Add a PDF, PNG or JPG up to 1 MB, as base64', status: 201,
  body: z.strictObject({ name: text(120), category: z.enum(['contract', 'identity', 'certificate', 'other']), content: z.base64('The file could not be read.').min(4, 'Choose a file.') }) }, async (req, b) => {
  const e = await loadEmployee(pool, req.user, req.params.id as string);
  if (!canOpenFiles(req.user, e.id)) throw forbidden();
  const content = Buffer.from(b.content, 'base64');
  if (content.length > 1024 * 1024) throw new AppError(413, 'TOO_LARGE', 'The file is larger than 1 MB.');
  const mime = typeOf(content), id = randomUUID();
  return transaction(async (tx) => {
    await tx.query('INSERT INTO documents (id, org_id, employee_id, name, category, mime, size, content, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, req.user.orgId, e.id, b.name, b.category, mime, content.length, seal(id, content), req.user.id]);
    await audit(tx, req, 'document.added', 'employee', e.id, { documentId: id, category: b.category });
    return { id };
  });
});
async function loadDocument(user: User, id: string) {
  const d = await one(pool, 'SELECT * FROM documents WHERE id = $1 AND org_id = $2', [id, user.orgId]);
  if (!d || !canOpenFiles(user, d.employee_id)) throw notFound('Document');
  return d;
}
route(peopleRoutes, 'get', '/documents/:id', { summary: 'Download a document; every download is written to the audit log' }, async (req, _b, res) => {
  const d = await loadDocument(req.user, req.params.id as string);
  const content = unseal(d.id, d.content);
  await audit(pool, req, 'document.opened', 'employee', d.employee_id, { documentId: d.id });
  res.attachment(d.name).type(d.mime).set('Cache-Control', 'no-store').send(content);
});
route(peopleRoutes, 'delete', '/documents/:id', { summary: 'Delete a document for good', permission: 'document.manage' }, async (req) => {
  const d = await loadDocument(req.user, req.params.id as string);
  await transaction(async (tx) => {
    await tx.query('DELETE FROM documents WHERE id = $1', [d.id]);
    await audit(tx, req, 'document.deleted', 'employee', d.employee_id, { documentId: d.id });
  });
});

const policy = z.strictObject({ title: text(150), body: text(20_000), audience: z.array(z.enum(roles)).min(1, 'Choose who may read it.') });
export const policiesFor = (db: Db, user: User) => many(db, `SELECT id, title, body, audience, version, updated_at AS "updatedAt" FROM policies WHERE org_id = $1 AND ($2 = ANY(audience) OR $3) ORDER BY title`, [user.orgId, user.role, can(user, 'people.manage')]);
route(peopleRoutes, 'get', '/policies', { summary: 'Company policies your role may read' }, async (req) => ({ data: await policiesFor(pool, req.user) }));
route(peopleRoutes, 'post', '/policies', { summary: 'Add a policy', permission: 'people.manage', status: 201, body: policy }, async (req, b) => transaction(async (tx) => {
  const p = await one(tx, 'INSERT INTO policies (org_id, title, body, audience) VALUES ($1,$2,$3,$4) RETURNING id', [req.user.orgId, b.title, b.body, b.audience]);
  await audit(tx, req, 'policy.added', 'policy', p.id, { title: b.title });
  return p;
}));
route(peopleRoutes, 'put', '/policies/:id', { summary: 'Change a policy', permission: 'people.manage', body: policy.extend({ version: z.number().int() }) }, async (req, b) => transaction(async (tx) => {
  const p = await one(tx, 'UPDATE policies SET title = $4, body = $5, audience = $6, version = version + 1, updated_at = now() WHERE id = $1 AND org_id = $2 AND version = $3 RETURNING id, version', [req.params.id, req.user.orgId, b.version, b.title, b.body, b.audience]);
  if (!p) throw conflict('CHANGED', 'This policy was changed or deleted. Reload the page and try again.');
  await audit(tx, req, 'policy.changed', 'policy', p.id, { title: b.title, version: p.version });
  return p;
}));
route(peopleRoutes, 'delete', '/policies/:id', { summary: 'Delete a policy; the assistant stops using it at once', permission: 'people.manage' }, async (req) => transaction(async (tx) => {
  const p = await one(tx, 'DELETE FROM policies WHERE id = $1 AND org_id = $2 RETURNING id, title', [req.params.id, req.user.orgId]);
  if (!p) throw notFound('Policy');
  await audit(tx, req, 'policy.deleted', 'policy', p.id, { title: p.title });
}));

// ───────────── Performance reviews: self review → manager review → shared → read
const reviewColumns = `r.id, r.cycle, r.goals, r.status, r.employee_id AS "employeeId", e.name AS employee, r.reviewer_id AS "reviewerId", m.name AS reviewer, r.self_text AS "selfText", r.self_rating AS "selfRating", r.manager_text AS "managerText", r.manager_rating AS "managerRating"`;
const reviewFrom = 'FROM reviews r JOIN employees e ON e.id = r.employee_id JOIN employees m ON m.id = r.reviewer_id';
/** The employee sees the manager's words only after the manager shares them. */
const hideDraft = (user: User, r: any) => (r.employeeId === user.id && !['shared', 'acknowledged'].includes(r.status) ? { ...r, managerText: null, managerRating: null } : r);
route(peopleRoutes, 'get', '/reviews', { summary: 'Your reviews, and those of people you may see' }, async (req) => {
  const params: unknown[] = [];
  return { data: (await many(pool, `SELECT ${reviewColumns} ${reviewFrom} WHERE ${visible(req.user, 'e', params)} OR r.reviewer_id = $${params.push(req.user.id)} ORDER BY r.cycle DESC, e.name LIMIT 200`, params)).map((r) => hideDraft(req.user, r)) };
});
route(peopleRoutes, 'post', '/reviews', { summary: 'Start a review; the reviewer is the person\'s manager', permission: 'review.manage', status: 201, body: z.strictObject({ employeeId: z.uuid('Choose a person.'), cycle: text(50), goals: text(2000) }) }, async (req, b) => transaction(async (tx) => {
  if (!(await canSee(tx, req.user, b.employeeId, false))) throw forbidden();
  const e = await loadEmployee(tx, req.user, b.employeeId);
  if (!e.manager_id) throw conflict('NO_MANAGER', 'This person has no manager yet. Add one first.');
  const r = await one(tx, 'INSERT INTO reviews (org_id, employee_id, reviewer_id, cycle, goals) VALUES ($1,$2,$3,$4,$5) RETURNING id', [req.user.orgId, e.id, e.manager_id, b.cycle, b.goals]);
  await queueEmail(tx, req.user.orgId, e, `Your review for ${b.cycle}`, 'Your review has started. Please write your own part first.', `review:${r.id}`);
  await audit(tx, req, 'review.started', 'employee', e.id, { cycle: b.cycle });
  return r;
}));
route(peopleRoutes, 'post', '/reviews/:id/next', { summary: 'Save your part and pass the review on', body: z.strictObject({ text: z.string().trim().max(3000).default(''), rating: z.number().int().min(1).max(5).optional() }) }, async (req, b) => transaction(async (tx) => {
  const r = await one(tx, 'SELECT * FROM reviews WHERE id = $1 AND org_id = $2 FOR UPDATE', [req.params.id, req.user.orgId]);
  if (!r || ![r.employee_id, r.reviewer_id].includes(req.user.id)) throw notFound('Review');
  const mine = req.user.id === r.employee_id;
  const step = ({ self_review: [true, 'manager_review', 'self'], manager_review: [false, 'shared', 'manager'], shared: [true, 'acknowledged', null] } as Record<string, [boolean, string, string | null]>)[r.status];
  if (!step || step[0] !== mine) throw conflict('NOT_YOUR_TURN', 'This review is waiting for the other person, or it is finished.');
  if (step[2]) {
    if (!b.text || !b.rating) throw new AppError(400, 'INVALID_INPUT', 'Write a few words and choose a rating.', [{ field: b.text ? 'rating' : 'text', message: 'This is needed.' }]);
    await tx.query(`UPDATE reviews SET ${step[2]}_text = $2, ${step[2]}_rating = $3, status = $4 WHERE id = $1`, [r.id, b.text, b.rating, step[1]]);
  } else await tx.query('UPDATE reviews SET status = $2 WHERE id = $1', [r.id, step[1]]);
  await audit(tx, req, `review.${step[1]}`, 'employee', r.employee_id, { cycle: r.cycle });
  return { status: step[1] };
}));
