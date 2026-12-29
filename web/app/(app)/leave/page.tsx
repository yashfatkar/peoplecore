'use client';
import { Act, FormButton, Heading, List, Load, Tag } from '@/components/ui';
import { api, download, showDate, words } from '@/lib/api';
import { leaveFields, leaveSchema } from '@/lib/schemas';

type Balance = { id: string; name: string; paid: boolean; allowed: number | null; used: number; pending: number; left: number | null };
export default function Leave() {
  return <Load<{ year: number; data: Balance[] }> path="/leave/balances">{({ year, data }) => <>
    <Heading title="My leave" note={`Your days for ${year}.`}>
      <Act run={() => download('/leave/calendar.ics', 'peoplecore-calendar.ics')}>Download calendar</Act>
      <FormButton label="Ask for leave" schema={leaveSchema} fields={leaveFields(data)} action="Send request" onSave={(v) => api('/leave/requests', 'POST', v)} /></Heading>
    <ul className="mb-6 grid gap-4 sm:grid-cols-3">{data.map((b) => <li key={b.id} className="panel"><p>{b.name}</p>
      {b.allowed === null ? <p className="mt-1 text-ink">No yearly limit. Lowers your pay.</p> : <><p className="mt-1 text-3xl font-bold text-ink">{b.left}<span className="text-base font-normal text-body"> of {b.allowed} left</span></p><p className="mt-1 text-sm">{b.used} used, {b.pending} waiting</p></>}</li>)}</ul>
    <List<any> path="/leave/requests" search={false} empty="You have not asked for leave yet." columns={[
      { head: 'Dates', cell: (r) => <b className="text-ink">{r.startDate === r.endDate ? showDate(r.startDate) : `${showDate(r.startDate)} to ${showDate(r.endDate)}`}</b> }, { head: 'Type', cell: (r) => r.type }, { head: 'Days', cell: (r) => r.days },
      { head: 'Status', cell: (r) => <><Tag>{r.status}</Tag>{r.status === 'pending' && <span className="mt-1 block text-sm">Waiting for {r.steps[r.step - 1] === 'hr' ? 'HR' : 'your manager'}</span>}</> }, { head: 'Note', cell: (r) => r.note ?? words(r.reason) },
      { head: 'Action', cell: (r) => (r.status === 'pending' || (r.status === 'approved' && r.startDate > new Date().toLocaleDateString('en-CA'))) && <Act sure="Cancel this leave? The days come back to your balance." run={() => api(`/leave/requests/${r.id}/cancel`, 'POST')}>Cancel leave</Act> }]} />
  </>}</Load>;
}
