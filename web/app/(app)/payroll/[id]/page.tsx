'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Act, Heading, Load, Table, Tag, useCan } from '@/components/ui';
import { api, download, hours, rupees, showMonth } from '@/lib/api';

type Slip = { id: string; code: string; name: string; gross: number; deductions: number; net: number; facts: { paidDays: string; monthDays: number; overtimeMinutes: number } };
type Run = { id: string; period: string; status: string; preparedBy: string; preparedByMe: boolean; approvedBy: string | null; monthOver: boolean; openItems: { key: string; text: string }[]; payslips: Slip[] };
const sum = (rows: Slip[], k: 'gross' | 'deductions' | 'net') => rows.reduce((t, r) => t + Math.round(r[k] * 100), 0) / 100;
export default function RunPage() {
  const { id } = useParams();
  const can = useCan();
  return <Load<Run> path={`/payroll/runs/${id}`}>{(r) => <><Heading title={showMonth(r.period)} note={<><Tag>{r.status}</Tag> Prepared by {r.preparedBy}{r.approvedBy && `, approved by ${r.approvedBy}`}</>}>
      {can('payroll.prepare') && r.status !== 'approved' && <Act look={r.status === 'draft' ? 'main' : 'plain'} run={() => api(`/payroll/runs/${id}/calculate`, 'POST')}>{r.status === 'draft' ? 'Calculate' : 'Calculate again'}</Act>}
      {can('payroll.approve') && r.status === 'calculated' && <Act look="main" sure="Approve this month? It cannot be changed afterwards." run={() => api(`/payroll/runs/${id}/approve`, 'POST')}>Approve</Act>}
      {r.status === 'approved' && <Act run={() => download(`/payroll/runs/${id}/bank-file`, `practice-bank-file-${r.period}.csv`)}>Download practice bank file</Act>}</Heading>
    {r.status !== 'approved' && (r.openItems.length > 0 || !r.monthOver) && <section className="mb-6 rounded-lg bg-warm-soft p-5 text-warm"><h2 className="text-warm">This month cannot be approved yet</h2><ul className="mt-2 list-disc pl-5">{!r.monthOver && <li>The month is not over. You can look at the amounts already.</li>}{r.openItems.map((i) => <li key={i.key}>{i.text}</li>)}</ul>{r.openItems.length > 0 && <Link href={`/month-end?period=${r.period}`} className="mt-3 inline-block font-semibold underline underline-offset-4">Let the month-end helper write reminders</Link>}</section>}
    {r.payslips.length > 0 && <dl className="mb-6 grid gap-4 sm:grid-cols-3">{([['Total pay', 'gross'], ['Deductions', 'deductions'], ['Paid out', 'net']] as const).map(([label, k]) => <div key={k} className="panel"><dt>{label}</dt><dd className="mt-1 text-2xl font-bold text-ink">{rupees(sum(r.payslips, k))}</dd></div>)}</dl>}
    <Table rows={r.payslips} empty="Nothing is calculated yet." columns={[{ head: 'Person', cell: (s) => <><Link className="link" href={`/payslips/${s.id}`}>{s.name}</Link><span className="block text-sm">{s.code}</span></> }, { head: 'Paid days', right: true, cell: (s) => `${s.facts.paidDays} of ${s.facts.monthDays}` }, { head: 'Overtime', right: true, cell: (s) => s.facts.overtimeMinutes ? hours(s.facts.overtimeMinutes) : '' }, { head: 'Total pay', right: true, cell: (s) => rupees(s.gross) }, { head: 'Deductions', right: true, cell: (s) => rupees(s.deductions) }, { head: 'Paid out', right: true, cell: (s) => <b className="text-ink">{rupees(s.net)}</b> }]} /></>}</Load>;
}
