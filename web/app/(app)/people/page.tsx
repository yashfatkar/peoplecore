'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Dialog, FormButton, Heading, List, Tag, useCan } from '@/components/ui';
import { api } from '@/lib/api';
import { useChoices } from '@/lib/choices';
import { newPersonSchema, personFields } from '@/lib/schemas';

export default function People() {
  const can = useCan(), hr = can('people.manage');
  const { data: c } = useChoices(hr);
  const [made, setMade] = useState<{ name: string; firstPassword: string } | null>(null);
  return <><Heading title="People" note="Everyone in the company."><Link href="/people/chart" className="rounded-md border border-[#b3a2ae] bg-white px-4 py-2 font-semibold text-ink hover:bg-mist">Who reports to whom</Link>
      {hr && c && <FormButton label="Add a person" schema={newPersonSchema} initial={{ joinedOn: new Date().toLocaleDateString('en-CA') }} action="Add person" done={setMade} onSave={(v) => api('/employees', 'POST', v)}
        fields={[...personFields(c.departments, c.managers).slice(0, 2), { name: 'email', label: 'Work email', type: 'email' }, { name: 'phone', label: 'Phone (optional)', type: 'tel' }, ...personFields(c.departments, c.managers).slice(2), { name: 'shiftId', label: 'Shift', type: 'select', options: c.shifts }, { name: 'joinedOn', label: 'First day', type: 'date' }]} />}</Heading>
    <Dialog title="Person added" open={Boolean(made)} onClose={() => setMade(null)}><p>Give {made?.name} this first password. It is shown only now.</p><p className="my-4 rounded-md bg-mist p-4 text-center font-mono text-xl text-ink">{made?.firstPassword}</p><p>They can change it by clicking their name in the menu.</p></Dialog>
    <List<any> path="/employees" empty="Nobody here yet." columns={[{ head: 'Name', cell: (e) => <><Link className="link" href={`/people/${e.id}`}>{e.name}</Link><span className="block text-sm">{e.code}</span></> }, { head: 'Job', cell: (e) => e.title }, { head: 'Department', cell: (e) => e.department ?? '' }, { head: 'Manager', cell: (e) => e.manager ?? '' }, { head: 'Email', cell: (e) => e.email }, ...(hr ? [{ head: 'Status', cell: (e: any) => <Tag>{e.status}</Tag> }] : [])]} /></>;
}
