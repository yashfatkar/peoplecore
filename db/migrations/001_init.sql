-- PeopleCore tables. Every business row carries org_id, and foreign keys use
-- (org_id, id) pairs, so the database itself refuses links between two companies' data.
CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  -- Payroll rules are data, not code. See payrollRules in api/src/payroll.ts.
  payroll_rules jsonb NOT NULL DEFAULT '{"dayDivisor":"calendar","overtimeRate":1.5,"overtimeAfterMinutes":30,"maxOvertimeMinutesPerDay":240,"hoursPerDay":8,"rounding":"0.01"}'
);
CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  UNIQUE (org_id, id)
);
CREATE UNIQUE INDEX ON departments (org_id, lower(name));

-- An employee is also the person who signs in.
CREATE TABLE employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  code text NOT NULL,
  name text NOT NULL,
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'employee' CHECK (role IN ('employee','manager','hr','payroll','admin')),
  title text NOT NULL,
  phone text,
  department_id uuid,
  manager_id uuid,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  joined_on date NOT NULL,
  last_day date,
  status text NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding','active','leaving','left')),
  -- Made-up account number, only used in the practice bank file.
  bank_account text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (org_id, id), UNIQUE (org_id, code),
  CHECK (manager_id <> id),
  CHECK (last_day >= joined_on),
  CHECK (status NOT IN ('leaving','left') OR last_day IS NOT NULL),
  FOREIGN KEY (org_id, department_id) REFERENCES departments (org_id, id),
  FOREIGN KEY (org_id, manager_id) REFERENCES employees (org_id, id)
);
CREATE INDEX ON employees (org_id, manager_id);
CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES employees,
  family uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX ON refresh_tokens (family);
CREATE INDEX ON refresh_tokens (user_id);

-- Joining and leaving checklists
CREATE TABLE lifecycle_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('onboarding','offboarding')),
  title text NOT NULL,
  position int NOT NULL,
  done_at timestamptz,
  done_by uuid,
  UNIQUE (employee_id, kind, title),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id),
  FOREIGN KEY (org_id, done_by) REFERENCES employees (org_id, id)
);

-- Shifts and attendance. An end time at or before the start time means the shift ends the next day.
CREATE TABLE shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  break_minutes int NOT NULL DEFAULT 0 CHECK (break_minutes BETWEEN 0 AND 180),
  weekdays int[] NOT NULL CHECK (cardinality(weekdays) > 0 AND weekdays <@ ARRAY[1,2,3,4,5,6,7]), -- 1 = Monday
  UNIQUE (org_id, id), UNIQUE (org_id, name)
);
CREATE TABLE employee_shifts (
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  effective_from date NOT NULL,
  PRIMARY KEY (employee_id, effective_from),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id),
  FOREIGN KEY (org_id, shift_id) REFERENCES shifts (org_id, id)
);
CREATE TABLE holidays (
  org_id uuid NOT NULL REFERENCES orgs,
  day date NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (org_id, day)
);
CREATE TABLE attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  work_date date NOT NULL, -- the date the shift started, in the employee's time zone
  clock_in timestamptz NOT NULL,
  clock_out timestamptz,
  worked_minutes int NOT NULL DEFAULT 0 CHECK (worked_minutes >= 0),
  late_minutes int NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
  extra_minutes int NOT NULL DEFAULT 0 CHECK (extra_minutes >= 0), -- worked beyond the shift
  corrected boolean NOT NULL DEFAULT false,
  UNIQUE (employee_id, work_date),
  CHECK (clock_out > clock_in AND clock_out <= clock_in + interval '16 hours'),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id)
);
CREATE INDEX ON attendance (org_id, work_date);
CREATE TABLE attendance_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  work_date date NOT NULL,
  clock_in timestamptz NOT NULL,
  clock_out timestamptz NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (clock_out > clock_in AND clock_out <= clock_in + interval '16 hours'),
  CHECK (decided_by <> employee_id),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id),
  FOREIGN KEY (org_id, decided_by) REFERENCES employees (org_id, id)
);
CREATE UNIQUE INDEX one_open_correction ON attendance_corrections (employee_id, work_date) WHERE status = 'pending';

-- Leave
CREATE TABLE leave_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  paid boolean NOT NULL,
  days_per_year numeric(5,1), -- empty = no limit
  UNIQUE (org_id, id), UNIQUE (org_id, name)
);
CREATE TABLE leave_balances (
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  year int NOT NULL,
  allowed numeric(5,1) NOT NULL,
  used numeric(5,1) NOT NULL DEFAULT 0 CHECK (used >= 0),
  pending numeric(5,1) NOT NULL DEFAULT 0 CHECK (pending >= 0),
  PRIMARY KEY (employee_id, leave_type_id, year),
  CONSTRAINT enough_leave CHECK (used + pending <= allowed),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id),
  FOREIGN KEY (org_id, leave_type_id) REFERENCES leave_types (org_id, id)
);
CREATE TABLE leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  days numeric(5,1) NOT NULL CHECK (days > 0),
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  steps text[] NOT NULL, -- the approval chain, for example {manager,hr}
  step int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CHECK (end_date >= start_date),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id),
  FOREIGN KEY (org_id, leave_type_id) REFERENCES leave_types (org_id, id)
);
CREATE INDEX ON leave_requests (org_id, status);
-- One row for each day away. The primary key makes overlapping leave impossible.
CREATE TABLE leave_days (
  employee_id uuid NOT NULL REFERENCES employees,
  day date NOT NULL,
  request_id uuid NOT NULL REFERENCES leave_requests,
  amount numeric(2,1) NOT NULL CHECK (amount IN (0.5, 1)),
  CONSTRAINT leave_overlap PRIMARY KEY (employee_id, day)
);
CREATE INDEX ON leave_days (request_id);
CREATE TABLE leave_decisions (
  request_id uuid NOT NULL REFERENCES leave_requests,
  step int NOT NULL,
  approver_id uuid NOT NULL REFERENCES employees,
  approved boolean NOT NULL,
  note text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, step)
);

-- Payroll
CREATE TABLE pay_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('earning','deduction')),
  method text NOT NULL CHECK (method IN ('fixed','percent_of_basic')),
  value numeric(12,2) NOT NULL CHECK (value >= 0 AND (method = 'fixed' OR value <= 100)),
  max_amount numeric(12,2) CHECK (max_amount >= 0),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, name)
);
CREATE TABLE salaries (
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  effective_from date NOT NULL,
  monthly_basic numeric(12,2) NOT NULL CHECK (monthly_basic > 0),
  PRIMARY KEY (employee_id, effective_from),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id)
);
CREATE TABLE payroll_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  period date NOT NULL CHECK (extract(day FROM period) = 1),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','calculated','approved')),
  inputs_hash text, -- fingerprint of everything the calculation used
  prepared_by uuid NOT NULL REFERENCES employees,
  approved_by uuid REFERENCES employees,
  approved_at timestamptz,
  exported_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, period), -- a month can never be paid twice
  UNIQUE (org_id, id),
  CHECK (approved_by <> prepared_by)
);
CREATE TABLE payslips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  gross numeric(12,2) NOT NULL,
  deductions numeric(12,2) NOT NULL,
  net numeric(12,2) NOT NULL CHECK (net >= 0 AND net = gross - deductions),
  lines jsonb NOT NULL,
  facts jsonb NOT NULL, -- days, unpaid leave and overtime used for the calculation
  UNIQUE (run_id, employee_id),
  FOREIGN KEY (org_id, run_id) REFERENCES payroll_runs (org_id, id),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id)
);
CREATE INDEX ON payslips (employee_id);
-- One-time additions or deductions, for example to put right a mistake in an earlier month
CREATE TABLE pay_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  period date NOT NULL CHECK (extract(day FROM period) = 1),
  kind text NOT NULL CHECK (kind IN ('earning','deduction')),
  label text NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  created_by uuid NOT NULL REFERENCES employees,
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id)
);
CREATE INDEX ON pay_adjustments (org_id, period);
CREATE FUNCTION approved_payroll_is_final() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE run uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.run_id ELSE OLD.run_id END;
BEGIN
  IF (SELECT status FROM payroll_runs WHERE id = run) = 'approved' THEN RAISE EXCEPTION 'approved payslips cannot be changed'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER payslip_guard BEFORE INSERT OR UPDATE OR DELETE ON payslips FOR EACH ROW EXECUTE FUNCTION approved_payroll_is_final();

-- Performance
CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  reviewer_id uuid NOT NULL,
  cycle text NOT NULL,
  goals text NOT NULL,
  self_text text, self_rating int CHECK (self_rating BETWEEN 1 AND 5),
  manager_text text, manager_rating int CHECK (manager_rating BETWEEN 1 AND 5),
  status text NOT NULL DEFAULT 'self_review' CHECK (status IN ('self_review','manager_review','shared','acknowledged')),
  UNIQUE (employee_id, cycle),
  CHECK (reviewer_id <> employee_id),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id),
  FOREIGN KEY (org_id, reviewer_id) REFERENCES employees (org_id, id)
);

-- Documents are stored encrypted (AES-256-GCM)
CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('contract','identity','certificate','other')),
  mime text NOT NULL,
  size int NOT NULL,
  content bytea NOT NULL,
  uploaded_by uuid NOT NULL REFERENCES employees,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, employee_id) REFERENCES employees (org_id, id)
);
CREATE INDEX ON documents (employee_id);
CREATE TABLE policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  title text NOT NULL,
  body text NOT NULL,
  audience text[] NOT NULL DEFAULT '{employee,manager,hr,payroll,admin}',
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, title)
);

-- Background jobs: practice emails and the daily check
CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  kind text NOT NULL CHECK (kind IN ('email','daily_check')),
  payload jsonb NOT NULL DEFAULT '{}',
  dedupe_key text NOT NULL UNIQUE, -- the same job can never be queued twice
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','failed')),
  attempts int NOT NULL DEFAULT 0,
  result text,
  run_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_waiting ON jobs (run_at) WHERE status = 'queued';

-- Assistant: how each call went (never the question or the answer), and plans waiting for a person
CREATE TABLE ai_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  user_id uuid NOT NULL REFERENCES employees,
  request_id text NOT NULL,
  kind text NOT NULL,
  provider text, prompt_version text,
  latency_ms int, tokens int,
  outcome text NOT NULL,
  feedback text CHECK (feedback IN ('good','bad')),
  correction text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  user_id uuid NOT NULL REFERENCES employees,
  period date NOT NULL,
  state text NOT NULL CHECK (state IN ('waiting_approval','completed','rejected')),
  plan jsonb NOT NULL,
  results jsonb,
  decided_by uuid REFERENCES employees,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_waiting_plan ON agent_runs (user_id, period) WHERE state = 'waiting_approval';

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs,
  user_id uuid,
  action text NOT NULL,
  record_type text,
  record_id uuid,
  detail jsonb NOT NULL DEFAULT '{}',
  request_id text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_log (org_id, id DESC);
CREATE FUNCTION audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'audit_log cannot be changed'; END $$;
CREATE TRIGGER audit_guard BEFORE UPDATE OR DELETE ON audit_log
FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();
