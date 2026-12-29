'use client';
import { useState } from 'react';
import { Act, Heading, Load } from '@/components/ui';
import { api, clockTime, showDate } from '@/lib/api';

type Data = {
  leave: { id: string; employee: string; type: string; startDate: string; endDate: string; days: number; reason: string; leftAfter: number | null; stepName: string; stepsLeft: number }[];
  corrections: { id: string; employee: string; timezone: string; workDate: string; clockIn: string; clockOut: string; reason: string; oldIn: string | null; oldOut: string | null }[];
};
function Decide({ path }: { path: string }) {
  const [note, setNote] = useState('');
  const send = (approve: boolean) => () => api(`${path}/decision`, 'POST', { approve, note });
  return <div className="mt-4 flex flex-wrap items-start gap-2"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} aria-label="Note" placeholder="Note (optional)" className="field max-w-xs" /><Act look="main" run={send(true)}>Approve</Act><Act look="danger" run={send(false)}>Reject</Act></div>;
}
export default function Approvals() {
  return <><Heading title="Approvals" note="You can never decide on your own requests." />
    <Load<Data> path="/approvals">{(d) => <div className="grid gap-8">
      <section><h2 className="mb-3">Leave</h2>{d.leave.length === 0 ? <p className="panel">No leave requests are waiting for you.</p> : <div className="grid gap-4 lg:grid-cols-2">{d.leave.map((r) => <article key={r.id} className="panel">
        <h3 className="text-lg">{r.employee}, {r.days} {r.days === 1 ? 'day' : 'days'}</h3><p className="mt-1">{r.type}, {showDate(r.startDate)}{r.endDate !== r.startDate && ` to ${showDate(r.endDate)}`}</p>{r.reason && <p>“{r.reason}”</p>}
        <p className="mt-2 text-sm">{r.leftAfter !== null && `${r.leftAfter} days are left after this. `}{r.stepsLeft ? 'After you, HR decides too.' : ''}</p><Decide path={`/leave/requests/${r.id}`} /></article>)}</div>}</section>
      <section><h2 className="mb-3">Attendance corrections</h2>{d.corrections.length === 0 ? <p className="panel">No corrections are waiting for you.</p> : <div className="grid gap-4 lg:grid-cols-2">{d.corrections.map((c) => <article key={c.id} className="panel">
        <h3 className="text-lg">{c.employee}, {showDate(c.workDate)}</h3><p className="mt-1">Now: {c.oldIn ? `${clockTime(c.oldIn, c.timezone)} to ${c.oldOut ? clockTime(c.oldOut, c.timezone) : 'missing'}` : 'no record'}</p><p className="text-ink">Asked for: {clockTime(c.clockIn, c.timezone)} to {clockTime(c.clockOut, c.timezone)}</p><p>“{c.reason}”</p><Decide path={`/attendance/corrections/${c.id}`} /></article>)}</div>}</section></div>}</Load></>;
}
