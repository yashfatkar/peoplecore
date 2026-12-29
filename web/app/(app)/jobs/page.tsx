'use client';
import { Act, Heading, List, Tag } from '@/components/ui';
import { api, showTime } from '@/lib/api';

export default function Jobs() {
  return <><Heading title="Emails and jobs" note="Practice emails. Nothing leaves the app. A failed job is tried 3 times, then it waits here for you." />
    <List<any> path="/jobs" filter={{ name: 'status', label: 'Status', options: ['queued', 'done', 'failed'] }} empty="Nothing yet." columns={[{ head: 'Time', cell: (j) => showTime(j.createdAt) }, { head: 'What', cell: (j) => <><b className="text-ink">{j.subject ?? 'Daily check for missing clock-outs'}</b>{j.to && <span className="block text-sm">To {j.to}</span>}</> }, { head: 'Status', cell: (j) => <Tag>{j.status}</Tag> }, { head: 'Result', cell: (j) => j.result ?? '' }, { head: 'Action', cell: (j) => j.status === 'failed' && <Act run={() => api(`/jobs/${j.id}/retry`, 'POST')}>Try again</Act> }]} /></>;
}
