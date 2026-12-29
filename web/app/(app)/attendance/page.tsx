'use client';
import { useState } from 'react';
import { FormButton, Heading, List, useCan, useMe } from '@/components/ui';
import { api, clockTime, hours, showDate } from '@/lib/api';
import { correctionFields, correctionSchema } from '@/lib/schemas';

export default function Attendance() {
  const { data: me } = useMe();
  const can = useCan();
  const [everyone, setEveryone] = useState(false);
  const team = can('approval.decide');
  return <><Heading title={everyone ? 'Attendance' : 'My attendance'} note="Late counts from the start of the shift. Extra time is work beyond the shift.">
      <FormButton label="Ask for a correction" schema={correctionSchema} fields={correctionFields} action="Send request" onSave={(v) => api('/attendance/corrections', 'POST', v)} /></Heading>
    {team && <div role="group" aria-label="Whose records" className="mb-4 flex gap-2">{[['Mine', false], ['Everyone I can see', true]].map(([label, value]) => <button key={String(value)} aria-pressed={everyone === value} onClick={() => setEveryone(Boolean(value))} className="rounded border border-line bg-white px-3 py-1 text-ink aria-pressed:border-main aria-pressed:bg-main-soft">{String(label)}</button>)}</div>}
    <List<any> key={String(everyone)} path="/attendance" query={everyone ? '' : `employeeId=${me!.id}`} search={everyone} empty="No records yet. Clock in from My day." columns={[
      { head: 'Day', cell: (a) => <b className="whitespace-nowrap text-ink">{showDate(a.workDate)}</b> }, ...(everyone ? [{ head: 'Person', cell: (a: any) => a.employee }] : []),
      { head: 'Start', cell: (a) => clockTime(a.clockIn, a.timezone) }, { head: 'Finish', cell: (a) => a.clockOut ? clockTime(a.clockOut, a.timezone) : Date.now() - Date.parse(a.clockIn) < 16 * 3600_000 ? 'Working now' : <span className="text-bad">Missing</span> },
      { head: 'Worked', cell: (a) => a.clockOut ? hours(a.workedMinutes) : '' }, { head: 'Late', cell: (a) => a.lateMinutes ? hours(a.lateMinutes) : '' }, { head: 'Extra', cell: (a) => a.extraMinutes ? hours(a.extraMinutes) : '' }, { head: 'Note', cell: (a) => a.corrected ? 'Corrected' : '' }]} /></>;
}
