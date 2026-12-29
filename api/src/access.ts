import { type Db, one } from './db.js';
import { forbidden, notFound } from './http.js';

export const roles = ['employee', 'manager', 'hr', 'payroll', 'admin'] as const;
export type Role = (typeof roles)[number];
export type User = { id: string; orgId: string; role: Role; name: string; email: string; managerId: string | null; timezone: string };

/** Who may do what. This table is the only place roles are listed. Everyone may always use their own data. */
const permissions = {
  'people.manage': ['hr', 'admin'], // add and change people, joining and leaving, shifts, holidays, policies
  'role.manage': ['admin'],
  'approval.decide': ['manager', 'hr', 'admin'],
  'review.manage': ['manager', 'hr', 'admin'],
  'document.manage': ['hr', 'admin'],
  'payroll.read': ['payroll', 'admin'], // the only roles that see other people's pay
  'payroll.prepare': ['payroll'],
  'payroll.approve': ['admin'],
  'payroll.check': ['payroll', 'hr', 'admin'], // the month-end helper
  'report.read': ['manager', 'hr', 'admin'],
  'jobs.manage': ['hr', 'admin'],
  'audit.read': ['admin'],
} satisfies Record<string, Role[]>;
export type Permission = keyof typeof permissions;
export const can = (user: User, p: Permission) => (permissions[p] as Role[]).includes(user.role);
export const permissionsOf = (user: User) => (Object.keys(permissions) as Permission[]).filter((p) => can(user, p));

/** Everybody below a manager, at every level. UNION (not UNION ALL) stops if the data ever has a loop. */
const teamOf = (me: string) => `(WITH RECURSIVE team AS (SELECT id FROM employees WHERE manager_id = ${me}
  UNION SELECT e.id FROM employees e JOIN team ON e.manager_id = team.id) SELECT id FROM team)`;

/**
 * SQL condition for "employees whose private work data (attendance, leave, contact details) this person may see".
 * Lists, single records, reports and the assistant all use this one function. Pay has its own, stricter rule.
 */
export function visible(user: User, alias: string, params: unknown[], includeSelf = true): string {
  const p = (v: unknown) => `$${params.push(v)}::uuid`;
  const org = `${alias}.org_id = ${p(user.orgId)}`;
  if (user.role === 'hr' || user.role === 'admin') return includeSelf ? org : `${org} AND ${alias}.id <> ${p(user.id)}`;
  const me = p(user.id);
  const rules = includeSelf ? [`${alias}.id = ${me}`] : [];
  if (user.role === 'manager') rules.push(`${alias}.id IN ${teamOf(me)}`);
  return rules.length ? `${org} AND ${includeSelf ? '' : `${alias}.id <> ${me} AND `}(${rules.join(' OR ')})` : 'false';
}

export async function canSee(db: Db, user: User, employeeId: string, includeSelf = true) {
  const params: unknown[] = [employeeId];
  return Boolean(await one(db, `SELECT 1 FROM employees e WHERE e.id = $1 AND ${visible(user, 'e', params, includeSelf)}`, params));
}

/** Loads a person in the same company, or answers 404 (another company looks the same as "does not exist"). */
export async function loadEmployee(db: Db, user: User, id: string, lock = false) {
  const row = await one(db, `SELECT * FROM employees WHERE id = $1 AND org_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, user.orgId]);
  if (!row) throw notFound('Person');
  return row;
}
/** Nobody can approve their own request, whatever their role is. */
export async function mustDecideFor(db: Db, user: User, employeeId: string) {
  if (employeeId === user.id || !(await canSee(db, user, employeeId, false))) throw forbidden();
}
