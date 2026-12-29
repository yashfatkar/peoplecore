'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { Act, Button, Dialog, Facts, FormButton, Heading, Load, Problem, Tag, useCan, useMe } from '@/components/ui';
import { api, download, showDate, words } from '@/lib/api';
import { useChoices } from '@/lib/choices';
import { date, need, personFields, personSchema, roleOptions } from '@/lib/schemas';

type Task = { id: string; kind: string; title: string; doneAt: string | null; doneBy: string | null };
type Person = { id: string; code: string; name: string; title: string; email: string; role: string; managerId: string | null; departmentId: string | null; department: string | null; manager: string | null; inside: boolean; phone: string | null; timezone: string; joinedOn: string; lastDay: string | null; status: string; version: number; shift: string | null; tasks: Task[] };
export default function PersonPage() {
  const { id } = useParams<{ id: string }>();
  const { data: me } = useMe();
  const can = useCan(), cache = useQueryClient();
  const self = id === me!.id;
  const { data: c } = useChoices(can('people.manage'));
  return <Load<Person> path={`/employees/${id}`}>{(p) => {
    const change = can('people.manage') && !self && p.status !== 'left' && (p.role !== 'admin' || me!.role === 'admin');
    return <><Heading title={p.name} note={`${p.title}, ${p.code}`}>{change && c && <>
        <FormButton label="Change details" look="plain" schema={personSchema} initial={p} fields={personFields(c.departments, c.managers.filter((m) => m.value !== id))} action="Save" onSave={(v) => api(`/employees/${id}`, 'PATCH', { ...v, version: p.version })} />
        <FormButton label="Change shift" look="plain" schema={z.object({ shiftId: need('Choose a shift.'), from: date })} initial={{ from: new Date().toLocaleDateString('en-CA') }} fields={[{ name: 'shiftId', label: 'Shift', type: 'select', options: c.shifts }, { name: 'from', label: 'From', type: 'date' }]} action="Save" onSave={(v) => api(`/employees/${id}/shift`, 'PUT', v)} />
        {can('role.manage') && <FormButton label="Change role" look="plain" schema={z.object({ role: z.string() })} initial={p} fields={[{ name: 'role', label: 'Role', type: 'select', options: roleOptions, hint: 'The role decides what this person can see and do.' }]} action="Save" onSave={(v) => api(`/employees/${id}`, 'PATCH', { ...v, version: p.version })} />}
        {p.status !== 'leaving' && <FormButton label="Start leaving" look="plain" schema={z.object({ lastDay: date })} fields={[{ name: 'lastDay', label: 'Last working day', type: 'date', hint: 'Pay is counted up to this day.' }]} action="Start" onSave={(v) => api(`/employees/${id}/leaving`, 'POST', v)} />}</>}</Heading>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className="panel"><Facts rows={[['Email', p.email], ['Department', p.department], ['Manager', p.managerId && <Link className="link" href={`/people/${p.managerId}`}>{p.manager}</Link>], ['Role', roleOptions.find((r) => r.value === p.role)?.label],
          ...(p.inside ? ([['Status', <Tag key="s">{p.status}</Tag>], ['Phone', p.phone], ['Shift', p.shift], ['Time zone', p.timezone], ['First day', showDate(p.joinedOn)], ...(p.lastDay ? [['Last day', showDate(p.lastDay)]] : [])] as any) : [])]} />
          {!p.inside && <p className="mt-4 text-sm">Phone, dates and status are visible only to this person, their managers and HR.</p>}</section>
        {(['offboarding', 'onboarding'] as const).map((kind) => { const tasks = (p.tasks ?? []).filter((t) => t.kind === kind); const open = tasks.filter((t) => !t.doneAt).length; return tasks.length > 0 && <section key={kind} className="panel"><h2>{kind === 'onboarding' ? 'Joining tasks' : 'Leaving tasks'}</h2><p className="mt-1">{open ? `${open} still open` : 'All done'}</p>
          <ul className="mt-3">{tasks.map((t) => <li key={t.id} className="border-t border-line py-2"><label className="flex items-center gap-3"><input type="checkbox" className="size-5 accent-main" checked={Boolean(t.doneAt)} disabled={!change} onChange={(e) => api(`/tasks/${t.id}/done`, 'POST', { done: e.target.checked }).catch((err) => alert(err.message)).finally(() => cache.invalidateQueries())} /><span className="text-ink">{t.title}</span>{t.doneBy && <span className="ml-auto text-sm">{t.doneBy}</span>}</label></li>)}</ul>
          {kind === 'offboarding' && change && !open && <div className="mt-4"><Act look="danger" sure={`Close the account of ${p.name}? They are signed out at once.`} run={() => api(`/employees/${id}/left`, 'POST')}>Finish and close the account</Act></div>}</section>; })}
        {(self || can('document.manage')) && <Documents id={id} manage={can('document.manage')} />}
      </div></>;
  }}</Load>;
}
function Documents({ id, manage }: { id: string; manage: boolean }) {
  const cache = useQueryClient();
  const [open, setOpen] = useState(false), [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false);
  return <section className="panel"><div className="flex items-center justify-between gap-3"><h2>Documents</h2><Button look="plain" onClick={() => { setError(null); setOpen(true); }}>Add a file</Button></div><p className="mt-1 text-sm">Stored encrypted. Only this person and HR can open them.</p>
    <Load<{ data: { id: string; name: string; category: string; size: number; createdAt: string }[] }> path={`/employees/${id}/documents`}>{({ data }) => data.length === 0 ? <p className="mt-4">No documents yet.</p> : <ul className="mt-3">{data.map((d) => <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-3"><span><b className="break-all text-ink">{d.name}</b><span className="block text-sm">{words(d.category)}, {Math.ceil(d.size / 1024)} KB, {showDate(d.createdAt)}</span></span><span className="flex gap-2"><Act run={() => download(`/documents/${d.id}`, d.name)}>Download</Act>{manage && <Act look="danger" sure={`Delete ${d.name} for good?`} run={() => api(`/documents/${d.id}`, 'DELETE')}>Delete</Act>}</span></li>)}</ul>}</Load>
    <Dialog title="Add a file" open={open} onClose={() => setOpen(false)}><form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget), file = form.get('file') as File;
      setError(null);
      if (!file?.size) return setError(new Error('Choose a file.'));
      if (file.size > 1024 * 1024) return setError(new Error('The file is larger than 1 MB.'));
      setBusy(true);
      try {
        const content = await new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(',')[1]); r.onerror = () => fail(new Error('The file could not be read.')); r.readAsDataURL(file); });
        await api(`/employees/${id}/documents`, 'POST', { name: file.name.slice(0, 120), category: form.get('category'), content });
        await cache.invalidateQueries(); setOpen(false);
      } catch (err) { setError(err); } finally { setBusy(false); }
    }}><label className="font-semibold text-ink">File (PDF, PNG or JPG, up to 1 MB)<input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" className="field mt-1 font-normal" /></label>
      <label className="font-semibold text-ink">Kind<select name="category" className="field mt-1 font-normal">{['contract', 'identity', 'certificate', 'other'].map((k) => <option key={k} value={k}>{words(k)}</option>)}</select></label>
      <Problem error={error} /><div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Add file'}</Button><Button look="plain" onClick={() => setOpen(false)}>Cancel</Button></div></form></Dialog></section>;
}
