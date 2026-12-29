'use client';
import { Heading, List } from '@/components/ui';
import { showTime, words } from '@/lib/api';

export default function Audit() {
  return <><Heading title="Audit log" note="Who did what, and when. Nobody can change or delete these lines." />
    <List<any> path="/audit" empty="Nothing has happened yet." columns={[{ head: 'Time', cell: (a) => showTime(a.at) }, { head: 'Person', cell: (a) => a.user }, { head: 'Action', cell: (a) => <b className="text-ink">{words(a.action)}</b> }, { head: 'About', cell: (a) => a.subject ?? '' }, { head: 'Details', cell: (a) => <span className="break-all text-sm">{Object.entries(a.detail).map(([k, v]) => `${words(k)}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')}</span> }]} /></>;
}
