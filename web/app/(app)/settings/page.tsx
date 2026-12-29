'use client';
import { z } from 'zod';
import { FormButton, Heading, Load, Table } from '@/components/ui';
import { api, showDate } from '@/lib/api';
import { date, need } from '@/lib/schemas';

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const time = z.string().regex(/^\d\d:\d\d/, 'Choose a time.');
const shift = z.object({ name: need('Enter a name.', 100), startTime: time, endTime: time, breakMinutes: z.number('Enter the minutes.').int().min(0).max(180), week: z.string() }).transform(({ week, ...s }) => ({ ...s, weekdays: week.split('').map(Number) }));
export default function Settings() {
  return <><Heading title="Shifts and holidays" /><div className="grid gap-8">
    <section><div className="mb-3 flex items-end justify-between"><h2>Shifts</h2><FormButton label="Add a shift" look="plain" schema={shift} initial={{ breakMinutes: 60 }} action="Add shift" onSave={(v) => api('/shifts', 'POST', v)} fields={[{ name: 'name', label: 'Name' }, { name: 'startTime', label: 'Starts at', type: 'time' }, { name: 'endTime', label: 'Ends at', type: 'time', hint: 'A time before the start means the next morning.' }, { name: 'breakMinutes', label: 'Unpaid break (minutes)', type: 'number' }, { name: 'week', label: 'Working days', type: 'select', options: [{ value: '12345', label: 'Monday to Friday' }, { value: '123456', label: 'Monday to Saturday' }, { value: '1234567', label: 'Every day' }, { value: '67', label: 'Saturday and Sunday' }] }]} /></div>
      <Load<{ data: any[] }> path="/shifts">{({ data }) => <Table rows={data} empty="No shifts yet." columns={[{ head: 'Name', cell: (s) => <b className="text-ink">{s.name}</b> }, { head: 'Time', cell: (s) => `${s.startTime} to ${s.endTime}${s.endTime <= s.startTime ? ' next day' : ''}` }, { head: 'Break', cell: (s) => `${s.breakMinutes} min` }, { head: 'Days', cell: (s) => s.weekdays.map((d: number) => days[d - 1]).join(', ') }]} />}</Load></section>
    <section><div className="mb-3 flex items-end justify-between"><h2>Holidays</h2><FormButton label="Add a holiday" look="plain" schema={z.object({ day: date, name: need('Enter a name.', 100) })} action="Add holiday" onSave={(v) => api('/holidays', 'POST', v)} fields={[{ name: 'day', label: 'Day', type: 'date' }, { name: 'name', label: 'Name' }]} /></div>
      <Load<{ data: any[] }> path="/holidays">{({ data }) => <Table rows={data} empty="No holidays yet." columns={[{ head: 'Day', cell: (h) => <b className="text-ink">{showDate(h.day)}</b> }, { head: 'Name', cell: (h) => h.name }]} />}</Load></section>
    <section><div className="mb-3 flex items-end justify-between"><h2>Departments</h2><FormButton label="Add a department" look="plain" schema={z.object({ name: need('Enter a name.', 100) })} action="Add department" onSave={(v) => api('/departments', 'POST', v)} fields={[{ name: 'name', label: 'Name' }]} /></div>
      <Load<{ data: any[] }> path="/departments">{({ data }) => <Table rows={data} empty="No departments yet." columns={[{ head: 'Name', cell: (d) => d.name }]} />}</Load></section></div></>;
}
