import { hashPassword } from './auth.js';
import { many, one, transaction, type Db } from './db.js';
import { addDays, daysBetween, lastDayOf, local, measure, moment, weekday } from './time.js';

export const DEMO_PASSWORD = 'Demo@12345';
const TZ = 'Asia/Kolkata';

/** Made-up demo data. Runs once: it does nothing when any company exists. */
export async function seed(today = local(new Date(), TZ).date) {
  const hash = await hashPassword(DEMO_PASSWORD);
  await transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(7070708)');
    if (await one(tx, 'SELECT 1 FROM orgs LIMIT 1')) return;
    const id = async (sql: string, params: unknown[]) => (await one(tx, `${sql} RETURNING id`, params)).id as string;
    const company = async (slug: string, name: string) => {
      const org = await id('INSERT INTO orgs (slug, name) VALUES ($1,$2)', [slug, name]);
      const day = await id(`INSERT INTO shifts (org_id, name, start_time, end_time, break_minutes, weekdays) VALUES ($1,'Day shift','09:30','18:30',60,'{1,2,3,4,5}')`, [org]);
      const night = await id(`INSERT INTO shifts (org_id, name, start_time, end_time, break_minutes, weekdays) VALUES ($1,'Night shift','22:00','06:00',30,'{1,2,3,4,5}')`, [org]);
      for (const [n, paid, days] of [['Annual leave', true, 18], ['Sick leave', true, 10], ['Unpaid leave', false, null]]) await tx.query('INSERT INTO leave_types (org_id, name, paid, days_per_year) VALUES ($1,$2,$3,$4)', [org, n, paid, days]);
      for (const [n, kind, method, value, max] of [['House rent allowance', 'earning', 'percent_of_basic', 40, null], ['Travel allowance', 'earning', 'fixed', 1600, null], ['Provident fund', 'deduction', 'percent_of_basic', 12, 1800], ['Health cover', 'deduction', 'fixed', 500, null]])
        await tx.query('INSERT INTO pay_components (org_id, name, kind, method, value, max_amount) VALUES ($1,$2,$3,$4,$5,$6)', [org, n, kind, method, value, max]);
      return { org, day, night };
    };
    const { org, day, night } = await company('orion', 'Orion Works');
    const dep: Record<string, string> = {};
    for (const d of ['Leadership', 'People', 'Finance', 'Engineering', 'Support']) dep[d] = await id('INSERT INTO departments (org_id, name) VALUES ($1,$2)', [org, d]);
    let n = 0;
    const add = async (o: { org: string }, name: string, mail: string, role: string, title: string, department: string | null, manager: string | null, joined: string, basic: number, shift: string, extra: { left?: string; status?: string } = {}) => {
      n++;
      const e = await id('INSERT INTO employees (org_id, code, name, email, password_hash, role, title, department_id, manager_id, joined_on, last_day, status, phone, bank_account) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
        [o.org, `E${String(n).padStart(3, '0')}`, name, `${mail}@demo.test`, hash, role, title, department, manager, joined, extra.left ?? null, extra.status ?? 'active', `+91 90000 ${String(n).padStart(5, '0')}`, `TEST${String(n).padStart(8, '0')}`]);
      await tx.query('INSERT INTO employee_shifts (org_id, employee_id, shift_id, effective_from) VALUES ($1,$2,$3,$4)', [o.org, e, shift, joined]);
      if (basic) await tx.query('INSERT INTO salaries (org_id, employee_id, effective_from, monthly_basic) VALUES ($1,$2,$3,$4)', [o.org, e, joined, basic]);
      return e;
    };
    const thisMonth = `${today.slice(0, 7)}-01`, lastMonth = `${addDays(thisMonth, -1).slice(0, 7)}-01`, ago = (days: number) => addDays(today, -days);
    const o = { org };
    const anita = await add(o, 'Anita Rao', 'admin', 'admin', 'Operations Director', dep.Leadership, null, ago(1500), 150000, day);
    const hr = await add(o, 'Harsha Kulkarni', 'hr', 'hr', 'HR Officer', dep.People, anita, ago(900), 62000, day);
    const pay = await add(o, 'Pallavi Shah', 'payroll', 'payroll', 'Payroll Specialist', dep.Finance, anita, ago(800), 58000, day);
    const manoj = await add(o, 'Manoj Patil', 'manager', 'manager', 'Engineering Manager', dep.Engineering, anita, ago(1100), 95000, day);
    const esha = await add(o, 'Esha Joshi', 'employee', 'employee', 'Software Engineer', dep.Engineering, manoj, ago(500), 60000, day);
    const nikhil = await add(o, 'Nikhil Sawant', 'night', 'employee', 'Support Engineer', dep.Support, manoj, ago(420), 42000, night);
    const sana = await add(o, 'Sana Shaikh', 'sana', 'manager', 'Support Lead', dep.Support, anita, ago(700), 70000, day);
    const others = [
      await add(o, 'Rohan Deshmukh', 'rohan', 'employee', 'QA Engineer', dep.Engineering, manoj, ago(300), 52000, day),
      await add(o, 'Meera Iyer', 'meera', 'employee', 'Designer', dep.Engineering, manoj, addDays(lastMonth, 9), 55000, day),
      await add(o, 'Farhan Ali', 'farhan', 'employee', 'Support Agent', dep.Support, sana, ago(200), 32000, day),
      await add(o, 'Divya Nair', 'divya', 'employee', 'Support Agent', dep.Support, sana, ago(95), 32000, day),
      await add(o, 'Kiran More', 'kiran', 'employee', 'Support Agent', dep.Support, sana, ago(600), 34000, day, { left: addDays(lastMonth, 13), status: 'left' }),
    ];
    // One new person who is still joining
    const tara = await add(o, 'Tara Gokhale', 'tara', 'employee', 'Accountant', dep.Finance, pay, thisMonth, 48000, day, { status: 'onboarding' });
    await tx.query('UPDATE employees SET manager_id = $2 WHERE id = $1', [tara, anita]);
    for (const [i, t] of ['Sign the contract', 'Upload identity document', 'Set up salary with payroll', 'Give laptop and access card', 'Meet the manager', 'Read the company policies'].entries())
      await tx.query('INSERT INTO lifecycle_tasks (org_id, employee_id, kind, title, position, done_at, done_by) VALUES ($1,$2,$3,$4,$5,CASE WHEN $5 <= 3 THEN now() END, CASE WHEN $5 <= 3 THEN $6::uuid END)', [org, tara, 'onboarding', t, i + 1, hr]);

    // Holidays: one in the past and two coming
    const nextWorkday = (d: string) => { while (weekday(d) > 5) d = addDays(d, 1); return d; };
    const holidays = [nextWorkday(addDays(thisMonth, -45)), nextWorkday(addDays(today, 28)), nextWorkday(addDays(today, 75))];
    for (const [i, h] of holidays.entries()) await tx.query('INSERT INTO holidays (org_id, day, name) VALUES ($1,$2,$3)', [org, h, ['Founders Day', 'Spring Festival', 'Community Day'][i]]);

    // Leave: finished, waiting for the manager, and waiting for HR
    const types = Object.fromEntries((await many(tx, 'SELECT id, name FROM leave_types WHERE org_id = $1', [org])).map((t) => [t.name, t.id]));
    const people = [anita, hr, pay, manoj, esha, nikhil, sana, ...others, tara];
    for (const e of people) for (const year of new Set([today, lastMonth, addDays(today, 60)].map((d) => d.slice(0, 4))))
      await tx.query('INSERT INTO leave_balances (org_id, employee_id, leave_type_id, year, allowed) SELECT org_id, $2, id, $3, days_per_year FROM leave_types WHERE org_id = $1 AND days_per_year IS NOT NULL', [org, e, year]);
    const leave = async (e: string, type: string, from: string, count: number, status: string, reason: string, steps = ['manager'], step = 1, approver = manoj) => {
      const days: string[] = [];
      for (let d = from; days.length < count; d = addDays(d, 1)) if (weekday(d) <= 5 && !holidays.includes(d)) days.push(d);
      const r = await id('INSERT INTO leave_requests (org_id, employee_id, leave_type_id, start_date, end_date, days, reason, status, steps, step) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [org, e, types[type], days[0], days.at(-1), count, reason, status, steps, step]);
      await tx.query('INSERT INTO leave_days (employee_id, day, request_id, amount) SELECT $1, d, $2, 1 FROM unnest($3::date[]) d', [e, r, days]);
      if (status === 'approved' || step > 1) await tx.query('INSERT INTO leave_decisions (request_id, step, approver_id, approved) VALUES ($1,1,$2,true)', [r, approver]);
      const col = status === 'approved' ? 'used' : 'pending';
      await tx.query(`UPDATE leave_balances b SET ${col} = ${col} + d.n FROM (SELECT extract(year FROM day)::int AS y, sum(amount) AS n FROM leave_days WHERE request_id = $1 GROUP BY 1) d WHERE b.employee_id = $2 AND b.leave_type_id = $3 AND b.year = d.y`, [r, e, types[type]]);
      return days;
    };
    await leave(esha, 'Annual leave', addDays(lastMonth, 5), 2, 'approved', 'Family function');
    await leave(others[0], 'Unpaid leave', addDays(lastMonth, 16), 2, 'approved', 'Personal work');
    await leave(others[2], 'Sick leave', addDays(lastMonth, 11), 1, 'approved', 'Fever', ['manager'], 1, sana);
    await leave(esha, 'Annual leave', addDays(today, 14), 3, 'pending', 'Trip home');
    await leave(others[0], 'Annual leave', addDays(today, 32), 7, 'pending', 'Wedding in the family', ['manager', 'hr'], 2);

    // About six months of attendance. The pattern is fixed, so every start gives the same picture.
    const all = await many(tx, `SELECT e.id, e.joined_on, e.last_day, s.start_time, s.end_time, s.break_minutes, s.weekdays, s.id = $2 AS night FROM employees e JOIN employee_shifts x ON x.employee_id = e.id JOIN shifts s ON s.id = x.shift_id WHERE e.org_id = $1`, [org, night]);
    const away = new Set((await many(tx, `SELECT d.employee_id, d.day FROM leave_days d JOIN leave_requests r ON r.id = d.request_id WHERE r.status = 'approved'`)).map((d) => `${d.employee_id}${d.day}`));
    const from = `${addDays(thisMonth, -150).slice(0, 7)}-01`, rows: unknown[][] = [[], [], [], [], [], [], []];
    for (const [i, e] of all.entries()) for (const [k, d] of daysBetween(from, addDays(today, -1)).entries()) {
      if (d < e.joined_on || (e.last_day && d > e.last_day) || weekday(d) > 5 || holidays.includes(d) || away.has(`${e.id}${d}`)) continue;
      const roll = (i * 7 + k * 13) % 41;
      if (roll === 40 && d < lastMonth) continue; // a missed day now and then
      if (e.night && d === addDays(today, -1)) continue; // last night's shift may still be running
      const clockIn = new Date(moment(d, e.start_time, TZ).getTime() + (roll % 9 === 0 ? 18 : -(roll % 6)) * 60_000);
      const end = moment(e.night ? addDays(d, 1) : d, e.end_time, TZ);
      const clockOut = new Date(end.getTime() + (roll % 11 === 3 ? 75 : roll % 4) * 60_000);
      const m = measure(d, TZ, e, clockIn, clockOut, false);
      [e.id, d, clockIn, clockOut, m.worked, m.late, m.extra].forEach((v, c) => rows[c].push(v));
    }
    await tx.query(`INSERT INTO attendance (org_id, employee_id, work_date, clock_in, clock_out, worked_minutes, late_minutes, extra_minutes) SELECT $1, * FROM unnest($2::uuid[], $3::date[], $4::timestamptz[], $5::timestamptz[], $6::int[], $7::int[], $8::int[])`, [org, ...rows]);
    // Farhan forgot to clock out once last month, so the month cannot be paid until this is put right.
    await tx.query(`UPDATE attendance SET clock_out = NULL, worked_minutes = 0, extra_minutes = 0 WHERE id = (SELECT id FROM attendance WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3 ORDER BY work_date DESC LIMIT 1 OFFSET 2)`, [others[2], lastMonth, lastDayOf(lastMonth)]);

    await reviews(tx, org, manoj, esha, others[0], Number(today.slice(0, 4)));
    const policies: [string, string, string[]?][] = [
      ['Leave', 'Annual leave: everyone gets 18 days of annual leave each year. Ask at least 7 days before you want to go.\n\nSick leave: everyone gets 10 days of sick leave each year. Tell your manager on the same morning. A doctor note is needed when you are sick for more than 2 days.\n\nLong leave: a request for more than 5 days needs approval from your manager and then from HR.\n\nUnpaid leave: you can ask for unpaid leave when your annual leave is finished. Each unpaid day lowers your pay for that month.'],
      ['Working hours and overtime', 'Day shift is 09:30 to 18:30 with a one hour break. Night shift is 22:00 to 06:00 with a 30 minute break.\n\nOvertime is paid at 1.5 times the hourly pay. It counts when you work at least 30 minutes beyond your shift, up to 4 hours a day.\n\nForgot to clock in or out? Open My attendance and ask for a correction. Your manager approves it.'],
      ['Working from home', 'You can work from home up to 2 days a week. Agree on the days with your manager first. Support night shifts are always at the office.'],
      ['Expenses and travel', 'Keep every bill. Send travel expenses within 30 days. Meals on work trips are paid up to ₹800 a day.'],
      ['Leaving the company', 'The notice period is 30 days. Return your laptop and access card on the last working day. The last pay comes with the normal payroll of that month.'],
      ['Guide for managers', 'Decide on leave requests within 2 working days. Hold a review with each team member every half year. Never share one person\'s rating with another person.', ['manager', 'hr', 'admin']],
    ];
    for (const [title, body, audience] of policies) await tx.query(`INSERT INTO policies (org_id, title, body, audience) VALUES ($1,$2,$3,$4)`, [org, title, body, audience ?? ['employee', 'manager', 'hr', 'payroll', 'admin']]);

    // A second company, to prove that data never mixes
    n = 0;
    const z = await company('zenith', 'Zenith Labs');
    await add(z, 'Zoya Khan', 'zenith', 'admin', 'Founder', null, null, ago(300), 90000, z.day);
    await tx.query(`INSERT INTO policies (org_id, title, body) VALUES ($1,'Leave','Zenith gives 25 days of annual leave.')`, [z.org]);
  });
}

async function reviews(tx: Db, org: string, manoj: string, esha: string, rohan: string, year: number) {
  await tx.query(`INSERT INTO reviews (org_id, employee_id, reviewer_id, cycle, goals, status) VALUES ($1,$2,$3,$4,'Ship the new search page. Help one new colleague settle in.','self_review')`, [org, esha, manoj, `${year} second half`]);
  await tx.query(`INSERT INTO reviews (org_id, employee_id, reviewer_id, cycle, goals, status, self_text, self_rating) VALUES ($1,$2,$3,$4,'Bring automatic tests to the checkout flow.','manager_review','Most checkout steps now have tests. Two are left.',4)`, [org, rohan, manoj, `${year} second half`]);
  await tx.query(`INSERT INTO reviews (org_id, employee_id, reviewer_id, cycle, goals, status, self_text, self_rating, manager_text, manager_rating) VALUES ($1,$2,$3,$4,'Learn the payments code.','acknowledged','I can now fix payment problems alone.',4,'Learned fast and shared notes with the team. Next: lead a small project.',4)`, [org, esha, manoj, `${year} first half`]);
}
