import { expect, test } from 'vitest';
import { daysBetween, lastDayOf, local, measure, moment, workDate, type Shift } from '../src/time.js';

const IST = 'Asia/Kolkata';
const day: Shift = { start_time: '09:30', end_time: '18:30', break_minutes: 60, weekdays: [1, 2, 3, 4, 5] };
const night: Shift = { start_time: '22:00', end_time: '06:00', break_minutes: 30, weekdays: [1, 2, 3, 4, 5] };
const at = (d: string, t: string, tz = IST) => moment(d, t, tz);

test('leap years and month ends', () => {
  expect(lastDayOf('2028-02-01')).toBe('2028-02-29');
  expect(lastDayOf('2027-02-01')).toBe('2027-02-28');
  expect(daysBetween('2028-02-28', '2028-03-01')).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
});
test('local time is right in other zones and on the day the clocks change', () => {
  expect(at('2026-12-29', '09:30').toISOString()).toBe('2026-12-29T04:00:00.000Z');
  expect(at('2026-07-01', '09:00', 'America/New_York').toISOString()).toBe('2026-07-01T13:00:00.000Z');
  expect(at('2026-12-01', '09:00', 'America/New_York').toISOString()).toBe('2026-12-01T14:00:00.000Z');
  expect(local(new Date('2026-12-28T20:00:00Z'), IST)).toMatchObject({ date: '2026-12-29', time: '01:30' });
});
test('a night shift belongs to the day it started', () => {
  expect(workDate(at('2026-12-29', '01:00'), IST, night)).toBe('2026-12-28');
  expect(workDate(at('2026-12-29', '21:50'), IST, night)).toBe('2026-12-29');
  expect(workDate(at('2026-12-29', '01:00'), IST, day)).toBe('2026-12-29');
  // Monday night to Tuesday morning: 8 hours minus the break, nothing extra
  expect(measure('2026-12-28', IST, night, at('2026-12-28', '22:00'), at('2026-12-29', '06:00'), false)).toEqual({ worked: 450, late: 0, extra: 0 });
});
test('the night the clocks go forward has one hour less, and nobody is short', () => {
  const ny = 'America/New_York', shift = { ...night, weekdays: [6] }; // 7 to 8 March 2026
  expect(measure('2026-03-07', ny, shift, at('2026-03-07', '22:00', ny), at('2026-03-08', '06:00', ny), false)).toEqual({ worked: 390, late: 0, extra: 0 });
});
test('late start, overtime, short days and days off', () => {
  expect(measure('2026-12-28', IST, day, at('2026-12-28', '10:00'), at('2026-12-28', '20:00'), false)).toEqual({ worked: 540, late: 30, extra: 60 });
  expect(measure('2026-12-28', IST, day, at('2026-12-28', '09:30'), at('2026-12-28', '12:00'), false)).toEqual({ worked: 150, late: 0, extra: 0 });
  expect(measure('2026-12-27', IST, day, at('2026-12-27', '10:00'), at('2026-12-27', '14:00'), false)).toEqual({ worked: 240, late: 0, extra: 240 }); // Sunday
  expect(measure('2026-12-28', IST, day, at('2026-12-28', '09:30'), null, false)).toEqual({ worked: 0, late: 0, extra: 0 });
});
