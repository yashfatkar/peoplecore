'use client';
import { Heading, Load, Table, useMe } from '@/components/ui';
import { showMonth } from '@/lib/api';

type Month = { month: string; headcount: number; joined: number; left: number; attrition: number | null; attendance: number | null; expectedDays: number; presentDays: number; lateStarts: number };
type Report = { months: Month[]; departments: { name: string; people: number }[]; leave: { type: string; allowed: number; used: number; share: number | null }[]; explanations: string[] };
const percent = (n: number | null) => (n === null ? 'No data' : `${(n * 100).toFixed(1)}%`);
export default function Reports() {
  const { data: me } = useMe();
  return <><Heading title="Reports" note={me!.role === 'manager' ? 'These numbers cover your team, without you.' : 'These numbers cover the whole company.'} />
    <Load<Report> path="/reports/workforce">{(r) => { const now = r.months.at(-1)!, top = Math.max(...r.months.map((m) => m.headcount), 1), most = Math.max(...r.departments.map((d) => d.people), 1); return <div className="grid gap-6">
      <section className="panel"><h2>{now.headcount} people work here now</h2><p className="mt-1">Headcount at the end of each month</p>
        <ol className="mt-6 flex h-44 items-end gap-3">{r.months.map((m) => <li key={m.month} className="flex h-full flex-1 flex-col justify-end text-center"><span className="font-semibold text-ink">{m.headcount}</span><div className="mx-auto mt-1 w-full max-w-16 rounded-t bg-main" style={{ height: `${(m.headcount / top) * 75}%` }} aria-hidden="true" /><span className="mt-2 text-sm">{showMonth(m.month).slice(0, 3)}</span></li>)}</ol></section>
      <section><h2 className="mb-3">Month by month</h2><Table<Month & { id?: string }> rows={r.months.toReversed()} empty="No data yet." columns={[{ head: 'Month', cell: (m) => <b className="whitespace-nowrap text-ink">{showMonth(m.month)}</b> }, { head: 'Joined', right: true, cell: (m) => m.joined }, { head: 'Left', right: true, cell: (m) => m.left }, { head: 'Attrition', right: true, cell: (m) => percent(m.attrition) }, { head: 'Attendance', right: true, cell: (m) => percent(m.attendance) }, { head: 'Days worked', right: true, cell: (m) => `${m.presentDays} of ${m.expectedDays}` }, { head: 'Late starts', right: true, cell: (m) => m.lateStarts }]} /></section>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className="panel"><h2>People in each department</h2><ul className="mt-4 grid gap-3">{r.departments.map((d) => <li key={d.name}><p className="flex justify-between"><span>{d.name}</span><b className="text-ink">{d.people}</b></p><div className="mt-1 h-2 rounded-full bg-mist" aria-hidden="true"><div className="h-2 rounded-full bg-[#4f9ab5]" style={{ width: `${(d.people / most) * 100}%` }} /></div></li>)}</ul></section>
        <section className="panel"><h2>Leave used this year</h2>{r.leave.length === 0 ? <p className="mt-3">No data yet.</p> : <ul className="mt-4 grid gap-3">{r.leave.map((l) => <li key={l.type}><p className="flex justify-between"><span>{l.type}</span><span><b className="text-ink">{percent(l.share)}</b>, {l.used} of {l.allowed} days</span></p><div className="mt-1 h-2 rounded-full bg-mist" aria-hidden="true"><div className="h-2 rounded-full bg-[#4f9ab5]" style={{ width: `${(l.share ?? 0) * 100}%` }} /></div></li>)}</ul>}</section>
      </div>
      <details className="panel"><summary className="font-semibold text-main">How these numbers are calculated</summary><ul className="mt-3 list-disc pl-5">{r.explanations.map((e) => <li key={e}>{e}</li>)}</ul></details></div>; }}</Load></>;
}
