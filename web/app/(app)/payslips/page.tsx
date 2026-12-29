'use client';
import Link from 'next/link';
import { Heading, List } from '@/components/ui';
import { rupees, showMonth } from '@/lib/api';

export default function Payslips() {
  return <><Heading title="My payslips" note="Only you and payroll can open these." />
    <List<any> path="/payslips" search={false} empty="No payslip yet. It appears here when payroll for a month is approved." columns={[{ head: 'Month', cell: (s) => <Link className="link" href={`/payslips/${s.id}`}>{showMonth(s.period)}</Link> }, { head: 'Total pay', right: true, cell: (s) => rupees(s.gross) }, { head: 'Deductions', right: true, cell: (s) => rupees(s.deductions) }, { head: 'You get', right: true, cell: (s) => <b className="text-ink">{rupees(s.net)}</b> }]} /></>;
}
