import { Router } from 'express';
import { Redis } from 'ioredis';
import { visible, type User } from './access.js';
import { config } from './config.js';
import { many, one, pool } from './db.js';
import { page, paging, route } from './http.js';
import { askPython } from './intelligence.js';
import { addDays, local } from './time.js';

export const redis = config.redisUrl ? new Redis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false }) : null;
redis?.on('error', () => {}); // The cache is optional; the app works without it.

/** Sends only dates and department names to Python: no names, contact details or pay. */
export async function workforce(user: User, requestId: string) {
  const today = local(new Date(), user.timezone).date, from = `${addDays(`${today.slice(0, 7)}-01`, -150).slice(0, 7)}-01`; // this month and the five before it
  const key = `workforce:${user.id}:${user.role}:${today}`;
  const hit = await redis?.get(key).catch(() => null);
  if (hit) return JSON.parse(hit);
  const params: unknown[] = [];
  const where = visible(user, 'e', params, user.role !== 'manager');
  const people = await many(pool, `SELECT e.joined_on AS joined, CASE WHEN e.status IN ('leaving','left') THEN e.last_day END AS "left", coalesce(d.name, 'No department') AS department,
      coalesce((SELECT s.weekdays FROM employee_shifts x JOIN shifts s ON s.id = x.shift_id WHERE x.employee_id = e.id ORDER BY x.effective_from DESC LIMIT 1), '{1,2,3,4,5}') AS weekdays,
      ARRAY(SELECT a.work_date::text FROM attendance a WHERE a.employee_id = e.id AND a.work_date >= $${params.push(from)}) AS present,
      ARRAY(SELECT a.work_date::text FROM attendance a WHERE a.employee_id = e.id AND a.work_date >= $${params.length} AND a.late_minutes > 10) AS late,
      ARRAY(SELECT l.day::text FROM leave_days l JOIN leave_requests r ON r.id = l.request_id WHERE l.employee_id = e.id AND l.day >= $${params.length} AND r.status = 'approved') AS away
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE ${where} ORDER BY e.id`, params);
  const holidays = (await many(pool, 'SELECT day FROM holidays WHERE org_id = $1 AND day >= $2', [user.orgId, from])).map((h) => h.day);
  const p2: unknown[] = [];
  const leave = await many(pool, `SELECT t.name AS type, sum(b.allowed) AS allowed, sum(b.used) AS used FROM leave_balances b JOIN leave_types t ON t.id = b.leave_type_id JOIN employees e ON e.id = b.employee_id
    WHERE ${visible(user, 'e', p2, user.role !== 'manager')} AND e.status <> 'left' AND b.year = $${p2.push(Number(today.slice(0, 4)))} GROUP BY t.name ORDER BY t.name`, p2);
  const result = await askPython('/analytics/workforce', { today, start: from, people, holidays, leave }, requestId);
  await redis?.set(key, JSON.stringify(result), 'EX', 60).catch(() => {});
  return result;
}

export const reportRoutes = Router();
route(reportRoutes, 'get', '/reports/workforce', { summary: 'Headcount, joining, leaving, attendance and leave trends for the people you may see', permission: 'report.read' }, async (req) => workforce(req.user, req.requestId));
route(reportRoutes, 'get', '/audit', { summary: 'Who did what', permission: 'audit.read' }, async (req) => {
  const p = paging(req);
  return page(p, await many(pool, `SELECT a.id, a.action, a.record_type AS "recordType", a.record_id AS "recordId", a.detail, a.at, a.request_id AS "requestId", coalesce(u.name, 'System') AS "user", s.name AS subject
      FROM audit_log a LEFT JOIN employees u ON u.id = a.user_id LEFT JOIN employees s ON a.record_type = 'employee' AND s.id = a.record_id
      WHERE a.org_id = $1 AND a.action ILIKE $2 ORDER BY a.id DESC LIMIT $3 OFFSET $4`, [req.user.orgId, p.like, p.pageSize, p.offset]),
    (await one(pool, 'SELECT count(*) AS n FROM audit_log WHERE org_id = $1 AND action ILIKE $2', [req.user.orgId, p.like])).n);
});
