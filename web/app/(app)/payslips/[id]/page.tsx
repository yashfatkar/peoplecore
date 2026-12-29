'use client';
import { useParams } from 'next/navigation';
import { Button, Load } from '@/components/ui';
import { rupees, showMonth } from '@/lib/api';

type Line = { name: string; kind: 'earning' | 'deduction'; amount: string; how: string };
type Slip = { period: string; status: string; name: string; code: string; title: string; company: string; gross: number; deductions: number; net: number; lines: Line[]; facts: { paidDays: string; monthDays: number; unpaidDays: string } };
function Lines({ title, lines, total }: { title: string; lines: Line[]; total: number }) {
  return <section className="mt-6"><h2 className="border-b-2 border-ink pb-2">{title}</h2>
    <ul>{lines.map((l) => <li key={l.name} className="flex justify-between gap-4 border-b border-line py-3"><span><span className="text-ink">{l.name}</span><span className="block text-sm text-quiet">{l.how}</span></span><span className="whitespace-nowrap text-ink">{rupees(l.amount)}</span></li>)}</ul>
    <p className="flex justify-between py-3 font-semibold text-ink"><span>Total</span><span>{rupees(total)}</span></p></section>;
}
export default function Payslip() {
  const { id } = useParams();
  return <Load<Slip> path={`/payslips/${id}`}>{(s) => <article className="panel max-w-2xl md:p-8">
    <header className="flex flex-wrap items-start justify-between gap-4"><div><p>{s.company}</p><h1>Payslip for {showMonth(s.period)}</h1><p className="mt-2">{s.name}, {s.code}. {s.title}.</p></div><Button look="plain" className="no-print" onClick={() => window.print()}>Print</Button></header>
    {s.status !== 'approved' && <p className="mt-4 rounded-md bg-warm-soft px-3 py-2 text-warm">Not approved yet. The amounts can still change.</p>}
    <div className="mt-6 rounded-md bg-sky-soft p-5"><p>Paid out</p><p className="text-4xl font-bold tracking-tight text-ink">{rupees(s.net)}</p><p className="mt-1">{s.facts.paidDays} of {s.facts.monthDays} days paid{Number(s.facts.unpaidDays) ? `. Unpaid leave: ${s.facts.unpaidDays}` : ''}</p></div>
    <Lines title="Pay" lines={s.lines.filter((l) => l.kind === 'earning')} total={s.gross} /><Lines title="Deductions" lines={s.lines.filter((l) => l.kind === 'deduction')} total={s.deductions} />
    <p className="mt-4 text-sm">Practice payslip with made-up data. Not real pay or tax advice.</p></article>}</Load>;
}
