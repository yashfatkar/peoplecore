/** Dates and shifts. Every function here is pure, so the difficult cases are easy to test. */
export type Shift = { start_time: string; end_time: string; break_minutes: number; weekdays: number[] };

const formats = new Map<string, Intl.DateTimeFormat>();
/** The local date ("2026-12-29") and time ("18:05") of a moment in a time zone. */
export function local(at: Date, timeZone: string) {
  let f = formats.get(timeZone);
  if (!f) formats.set(timeZone, (f = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })));
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, asUtc: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) };
}
/** The exact moment of a local date and time. The second pass is needed on days when the clocks change. */
export function moment(date: string, time: string, timeZone: string): Date {
  const wanted = Date.parse(`${date}T${time.slice(0, 5)}:00Z`);
  let guess = wanted;
  for (let i = 0; i < 2; i++) guess += wanted - local(new Date(guess), timeZone).asUtc;
  return new Date(guess);
}
export function addDays(date: string, n: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
}
export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7; // 1 = Monday
export function daysBetween(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export const lastDayOf = (period: string) => { const [y, m] = period.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
export const isTimeZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

export const isOvernight = (s: Shift) => s.end_time <= s.start_time;
/**
 * Which day does a clock-in belong to? For a night shift 22:00 to 06:00, arriving at 01:00 on Tuesday is
 * a late start of Monday's shift, not an early start of Tuesday's.
 */
export function workDate(at: Date, timeZone: string, shift: Shift | undefined) {
  const now = local(at, timeZone);
  return shift && isOvernight(shift) && now.time < shift.end_time.slice(0, 5) ? addDays(now.date, -1) : now.date;
}
const minutes = (a: Date, b: Date) => Math.floor((b.getTime() - a.getTime()) / 60_000);

/** Worked, late and extra minutes for one day. A day with no shift (or a holiday) counts fully as extra. */
export function measure(date: string, timeZone: string, shift: Shift | undefined, clockIn: Date, clockOut: Date | null, dayOff: boolean) {
  const planned = shift && !dayOff && shift.weekdays.includes(weekday(date)) ? shift : undefined;
  const start = planned && moment(date, planned.start_time, timeZone);
  const late = start ? Math.max(minutes(start, clockIn), 0) : 0;
  if (!clockOut) return { worked: 0, late, extra: 0 };
  const total = minutes(clockIn, clockOut);
  // The break is only taken off a day that is long enough to have one.
  const worked = total - (shift && total > 5 * 60 ? shift.break_minutes : 0);
  if (!planned) return { worked, late: 0, extra: worked };
  const end = moment(isOvernight(planned) ? addDays(date, 1) : date, planned.end_time, timeZone);
  return { worked, late, extra: Math.max(worked - (minutes(start!, end) - planned.break_minutes), 0) };
}
