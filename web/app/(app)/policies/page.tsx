'use client';
import { z } from 'zod';
import { Act, FormButton, Heading, Load, useCan, type FormField } from '@/components/ui';
import { api, showDate } from '@/lib/api';
import { need } from '@/lib/schemas';

type Policy = { id: string; title: string; body: string; audience: string[]; version: number; updatedAt: string };
const everyone = ['employee', 'manager', 'hr', 'payroll', 'admin'], leaders = ['manager', 'hr', 'admin'];
const schema = z.object({ title: need('Enter a title.', 150), body: need('Write the policy.', 20000), for: z.string() }).transform(({ for: who, ...v }) => ({ ...v, audience: who === 'leaders' ? leaders : everyone }));
const fields: FormField[] = [{ name: 'title', label: 'Title' }, { name: 'body', label: 'Text', type: 'textarea', hint: 'Leave an empty line between topics. The assistant answers from one topic at a time.' }, { name: 'for', label: 'Who may read it', type: 'select', options: [{ value: 'everyone', label: 'Everyone' }, { value: 'leaders', label: 'Managers, HR and admin' }] }];
export default function Policies() {
  const edit = useCan()('people.manage');
  return <><Heading title="Policies" note="The assistant answers from these texts.">{edit && <FormButton label="Add a policy" schema={schema} fields={fields} action="Add policy" onSave={(v) => api('/policies', 'POST', v)} />}</Heading>
    <Load<{ data: Policy[] }> path="/policies">{({ data }) => data.length === 0 ? <p className="panel">No policies yet.</p> : <div className="grid gap-3">{data.map((p) => <details key={p.id} className="panel"><summary className="font-semibold text-ink">{p.title}{!p.audience.includes('employee') && <span className="ml-2 font-normal text-quiet">(managers, HR and admin)</span>}</summary>
      <p className="mt-3 max-w-prose whitespace-pre-line">{p.body}</p><p className="mt-3 text-sm">Version {p.version}, {showDate(p.updatedAt)}</p>
      {edit && <div className="mt-4 flex gap-2"><FormButton label="Change" look="plain" schema={schema} fields={fields} initial={{ ...p, for: p.audience.includes('employee') ? 'everyone' : 'leaders' }} action="Save" onSave={(v) => api(`/policies/${p.id}`, 'PUT', { ...v, version: p.version })} /><Act look="danger" sure={`Delete the policy “${p.title}”?`} run={() => api(`/policies/${p.id}`, 'DELETE')}>Delete</Act></div>}</details>)}</div>}</Load></>;
}
