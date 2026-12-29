'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Form, Heading, Load, useMe } from '@/components/ui';
import { api } from '@/lib/api';
import { passwordSchema, phoneSchema } from '@/lib/schemas';

export default function Account() {
  const { data: me } = useMe();
  const cache = useQueryClient();
  const [saved, setSaved] = useState('');
  return <><Heading title="My account" note={me!.email}><Link className="link" href={`/people/${me!.id}`}>My details and documents</Link></Heading>
    <p role="status" className="mb-4 font-semibold text-good empty:hidden">{saved}</p>
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <section className="panel"><h2 className="mb-4">Phone</h2><Load<any> path={`/employees/${me!.id}`}>{(p) => <Form schema={phoneSchema} initial={p} fields={[{ name: 'phone', label: 'Phone number', type: 'tel' }]} action="Save phone" onSave={async (v) => { await api('/me', 'PATCH', v); await cache.invalidateQueries(); setSaved('Your phone number is saved.'); }} />}</Load></section>
      <section className="panel"><h2 className="mb-4">Password</h2><Form schema={passwordSchema} fields={[{ name: 'current', label: 'Current password', type: 'password' }, { name: 'next', label: 'New password', type: 'password', hint: 'At least 10 characters. Your other devices are signed out.' }]} action="Change password" onSave={async (v) => { await api('/me/password', 'POST', v); setSaved('Your password is changed.'); }} /></section></div></>;
}
