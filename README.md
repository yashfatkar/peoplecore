# PeopleCore

An HRMS (human resource management system). It covers a person's whole time in a company: joining, attendance, leave, reviews, monthly pay and leaving.

## Start it

1. Install and open **Docker Desktop**. Wait until it says it is running.
2. Double-click **START-WINDOWS.bat**. The first start takes several minutes.
3. The app opens at <http://localhost:3007>.

On Mac or Linux: `cp .env.example .env && docker compose up --build -d --wait`

| Stop | Start again with fresh demo data | See messages from the programs |
|---|---|---|
| `docker compose down` | `docker compose down -v`, then start | `docker compose logs -f` |

If port 3007 is busy, change `WEB_PORT` in `.env`.

## Demo sign-ins

The password for everyone is `Demo@12345`.

| Email | Role | What they can do |
|---|---|---|
| employee@demo.test | Employee | Own attendance, leave, payslips, reviews and documents |
| manager@demo.test | Manager | The same, plus approvals and reports for the team. Never sees pay |
| hr@demo.test | HR officer | Adds and changes people, joining and leaving, shifts, policies. Never sees pay |
| payroll@demo.test | Payroll | Sets pay and prepares each month. Cannot approve it |
| admin@demo.test | Admin | Approves payroll, changes roles, reads the audit log |
| night@demo.test | Employee | Works the night shift |
| zenith@demo.test | Admin of another company | Sees none of the above. This shows that data never mixes |

`sana`, `rohan`, `meera`, `farhan`, `divya` and `tara` @demo.test work too.

## Try the main story

1. **Payroll** signs in, opens Payroll, starts last month and selects **Calculate**. The page says that Farhan forgot to clock out once, so the month cannot be approved.
2. Payroll opens the **Month-end helper**, checks the month, reads the reminder and approves it.
3. **farhan** signs in, opens My attendance and asks for a correction of that day.
4. **sana** (his manager) approves it on the Approvals page.
5. **Payroll** selects **Calculate again**. **Admin** opens the month and approves it.
6. **employee** opens My payslips. Every line explains how it was calculated.

## How it is built

```mermaid
flowchart LR
  B[Browser] --> W[Website: Next.js]
  W --> A[Main API: Express]
  A --> D[(PostgreSQL)]
  A --> R[(Redis: report cache)]
  A --> P[Python service: FastAPI]
  K[Worker: emails and daily check] --> D
```

| Folder | Job |
|---|---|
| `web` | The screens. It has no rule that safety depends on |
| `api` | All rules, permissions and saving. The only program that uses the database |
| `intelligence` | Python: payroll engine, reports, assistant. It stores nothing |
| `db/migrations` | The database tables. New files run by themselves at start |
| `samples/payroll-example.json` | One payslip worked out by hand. A test compares the engine with it |

In `api/src`: `access.ts` (who may do what), `time.ts` (shifts, time zones), `people.ts`, `work.ts` (attendance and leave), `payroll.ts`, `jobs.ts`, `assistant.ts`.

### Main decisions

| Problem | What the app does | Where |
|---|---|---|
| A month is paid twice | The database allows one run for each month. Approving twice acts once | `payroll_runs` table |
| One person pays anyone they like | The person who prepares cannot approve. Nobody changes their own pay | `payroll.ts` |
| Data changes after the calculation | A fingerprint of all inputs is saved. If it differs, approval is refused until payroll calculates again | `payroll.ts`, `fingerprint` |
| An approved month is wrong | It never changes. Payroll adds a one-time change to the next month | `payslip_guard`, `pay_adjustments` |
| Money loses a paisa | Python uses exact decimals. Each line is rounded once, halves go up, and totals add the rounded lines | `intelligence/app/payroll.py` |
| Leave overlaps, even with two clicks together | One database row for each person and day, so a second one is impossible | `leave_days` table |
| Leave balance goes below zero | The balance changes in the same transaction, and the database checks it | `enough_leave` rule |
| A night shift crosses midnight | The record belongs to the day the shift started, in the person's own time zone | `time.ts`, `workDate` |
| Somebody looks at another person's pay | They get "not found", and the try is written to the audit log | `payroll.ts` |
| Documents leak from the database | Files are encrypted (AES-256-GCM). Every download is logged | `people.ts`, `seal` |
| A job fails | Tried 3 times with longer waits, then it waits on the Emails and jobs page with **Try again** | `jobs.ts` |
| Python service is down | Attendance, leave and old payslips still work. Only calculating, reports and the assistant wait | `intelligence.ts` |

The job queue is a PostgreSQL table, not BullMQ, because an email must be saved in the same transaction as the change it tells about. SQL is written directly with `pg` and always uses parameters, because locks and access filters are clearer that way.

### How pay is calculated

1. **Basic pay** × paid days ÷ days in the month. Paid days leave out unpaid leave and the days before joining or after leaving.
2. **Allowances** are a fixed amount (for paid days) or a percentage of basic pay.
3. **Overtime** = basic pay ÷ working days ÷ 8 × hours × 1.5. It counts from 30 extra minutes, up to 4 hours a day.
4. **Deductions** are a fixed amount or a percentage, with an optional limit.

Admins change these numbers on the Payroll page. They are practice rules, not the law of any country.

### The assistant

1. The API collects only what the signed-in person may see: company policies for their role, and their own leave, shift and attendance. Pay amounts, phone numbers and documents are never included.
2. Python ranks these texts against the question.
3. The answer is made only from the best ones, with links. If nothing matches, it says so.

Texts are read fresh for each question, so there is no stored search index that could keep a deleted policy. The built-in provider needs no key: it shows the matching text and does not write its own. To use a real model, set the `AI_` values in `.env`. If the model fails, the app goes back to the built-in one.

The **month-end helper** can only suggest reminders. The app decides who receives each one, the person approves, and the open items are checked again before sending. Prompts and their versions are in `intelligence/app/ai.py`; test questions are in `intelligence/tests/golden.json`.

## API documentation

`http://localhost:3007/api/v1/openapi.json` lists every endpoint with its input. To use it, choose **Import** in Postman (or open editor.swagger.io) and give it this file. Sign in with `POST /auth/login` first, and send the header `X-PeopleCore: 1` with every change.

Errors always look like this: `{ "error": { "code", "message", "details", "requestId" } }`

## Tests

With Python 3.13, Node 22 and a PostgreSQL database called `peoplecore_test` (user and password `peoplecore`):

```
cd intelligence && pip install -r requirements-dev.txt && python -m pytest
uvicorn app.main:app --port 8000        (leave it running, use a new window)
cd api && npm ci && npm test
cd web && npm ci && npm test
cd web && npx playwright install chromium && npm run e2e      (the app must be running)
```

GitHub runs all of these by itself after every push (`.github/workflows/ci.yml`).

## Put it online (Render, free plan)

1. Push this folder to a GitHub repository.
2. In Render choose **New > Blueprint** and pick the repository.
3. For `DATABASE_URL`, paste the **Internal Database URL** of your Render PostgreSQL database. It can be one you already use for another project: PeopleCore keeps its tables in its own area called `peoplecore`. The web service must be in the **same region** as the database.

Render gives HTTPS. The free plan sleeps when unused, so the first visit is slow, and jobs wait until the app wakes. Keep `DOCUMENT_KEY` safe: without it, stored documents cannot be opened.

**Backup:** `docker compose exec -T db pg_dump -U peoplecore peoplecore > backup.sql`
**Restore into an empty database:** `docker compose exec -T db psql -U peoplecore peoplecore < backup.sql`
(In Windows, run these in Command Prompt, not PowerShell.)

**Go back to an older version:** in Render open the service, choose the earlier deploy and select **Rollback**.

**Switch the assistant off:** set `AI_ENABLED=false` and restart.

**Health:** `/ready` and `/metrics` are on the API's own port inside Docker. `/metrics` needs the internal token.

## If something goes wrong

| Sign | Look at | Do |
|---|---|---|
| A payslip looks wrong | The payslip: each line shows its calculation. Then attendance and leave for that month | Before approval: fix and calculate again. After approval: add a one-time change |
| "Payroll for this month already exists" | The Payroll page | Open that month. Nothing was paid twice |
| Somebody tried to open another person's pay | Audit log, search `payslip.refused` | Talk to the person. Admin can change the role |
| Emails or the daily check fail | Emails and jobs, status Failed | Read the result, fix the cause, select **Try again** |
| The assistant gives bad answers | Feedback is saved in the `ai_requests` table | Fix the policy text, or switch the assistant off |

## Known limits

- Email and the bank file are practice versions. No real email or payment is sent. The calendar is a file to download, not a live connection.
- Pay for a month uses the salary in force on its last day. A rise in the middle of a month is not split.
- An absent day without leave does not lower pay. It shows in the reports only.
- One attendance record for each day: no split shifts.
- A new holiday does not give back days of leave that was already approved.
- Leave balances start new each year. Unused days are not carried over.
- The assistant's answers arrive all at once, not word by word, and the chat is cleared when you leave the page.
- There is no staging site, automatic backup or alerting. Set these up before real use.
