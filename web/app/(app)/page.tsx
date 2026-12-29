'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { bar, DayStrip } from '@/components/strip';
import { Act, Heading, Load, Problem, useCan, useMe, Waiting } from '@/components/ui';
import { api, clockTime, hours, showDate } from '@/lib/api';

type Today = { workDate: string; timezone: string; working: boolean; holiday: string | null; onLeave: boolean; shift: { name: string; startTime: string; endTime: string } | null; record: { clockIn: string; clockOut: string | null; workedMinutes: number; lateMinutes: number; extraMinutes: number } | null };
export default function MyDay() {
  const { data: me } = useMe();
  const can = useCan();
  const { data: t, error } = useQuery<Today>({ queryKey: ['/attendance/today'], queryFn: () => api('/attendance/today') });
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(timer); }, []);
  if (error) return <Problem error={error} />;
  if (!t) return <Waiting />;
  const r = t.record, running = r && !r.clockOut;
  const status = running ? `You started at ${clockTime(r.clockIn, t.timezone)}.` : r ? `You worked ${hours(r.workedMinutes)}${r.extraMinutes ? `, ${hours(r.extraMinutes)} more than your shift` : ''}.` : t.onLeave ? 'You are on leave today.' : t.holiday ? `Today is a holiday: ${t.holiday}.` : !t.working ? 'Today is a day off.' : 'You have not started yet.';
  const worked = r ? (() => { const b = bar(clockTime(r.clockIn, t.timezone), clockTime(r.clockOut ?? now.toISOString(), t.timezone)); return b.end - b.start === 1440 ? { ...b, end: b.start + 1 } : b; })() : undefined;
  return (
    <>
      <Heading title={`Hello, ${me!.name.split(' ')[0]}`} note={showDate(t.workDate)} />
      <section className="panel mb-6">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
          <div><h2>{status}</h2><p className="mt-1">{t.shift ? `${t.shift.name}, ${t.shift.startTime} to ${t.shift.endTime}` : 'You have no shift yet.'}{r && r.lateMinutes > 10 ? `. ${hours(r.lateMinutes)} late.` : ''}</p></div>
          {running ? <Act look="main" run={() => api('/attendance/clock-out', 'POST')}>Clock out</Act> : !r && <Act look="main" run={() => api('/attendance/clock-in', 'POST')}>Clock in</Act>}
        </div>
        <DayStrip plan={t.shift && t.working ? bar(t.shift.startTime, t.shift.endTime) : undefined} worked={worked} label={`${status} ${t.shift ? `Shift ${t.shift.startTime} to ${t.shift.endTime}` : ''}`} />
        <p className="mt-2 flex flex-wrap gap-x-5 text-sm"><span><span className="mr-1.5 inline-block size-3 rounded-sm bg-sky" />Your shift</span><span><span className="mr-1.5 inline-block size-3 rounded-sm bg-main" />Your work</span></p>
      </section>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className="panel"><div className="flex justify-between"><h2>Leave you have left</h2><Link className="link" href="/leave">My leave</Link></div>
          <Load<{ data: { id: string; name: string; allowed: number | null; left: number | null; pending: number }[] }> path="/leave/balances">{(b) => <ul className="mt-3">{b.data.filter((x) => x.allowed !== null).map((x) => <li key={x.id} className="border-t border-line py-3 first:border-0">
            <p className="flex justify-between"><span>{x.name}</span><span><b className="text-ink">{x.left}</b> of {x.allowed} days</span></p>
            <div className="mt-2 h-2 rounded-full bg-mist" aria-hidden="true"><div className="h-2 rounded-full bg-main" style={{ width: `${((x.left ?? 0) / x.allowed!) * 100}%` }} /></div></li>)}</ul>}</Load></section>
        <section className="panel"><h2>Coming holidays</h2>
          <Load<{ data: { day: string; name: string }[] }> path="/holidays">{(h) => { const next = h.data.filter((x) => x.day >= t.workDate).slice(0, 4); return next.length ? <ul className="mt-3">{next.map((x) => <li key={x.day} className="flex justify-between border-t border-line py-3 first:border-0"><span>{x.name}</span><span className="text-ink">{showDate(x.day)}</span></li>)}</ul> : <p className="mt-3">No holidays are planned.</p>; }}</Load></section>
        {can('approval.decide') && <Load<{ leave: unknown[]; corrections: unknown[] }> path="/approvals">{(a) => { const n = a.leave.length + a.corrections.length; return <section className="panel"><h2>{n ? `${n} ${n === 1 ? 'request waits' : 'requests wait'} for you` : 'No requests are waiting for you'}</h2><Link className="link mt-2 inline-block" href="/approvals">Open approvals</Link></section>; }}</Load>}
      </div>
    </>
  );
}
