'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { Form } from '@/components/ui';
import { api } from '@/lib/api';

const demo = [['Employee', 'employee'], ['Manager', 'manager'], ['HR officer', 'hr'], ['Payroll', 'payroll'], ['Admin', 'admin']];
export default function Login() {
  const router = useRouter(), cache = useQueryClient();
  const [chosen, choose] = useState('employee');
  return (
    <main className="grid min-h-screen md:grid-cols-[1.1fr_1fr]">
      <section className="flex flex-col justify-between gap-10 bg-ink p-8 text-[#ecdce7] md:p-14">
        <p className="text-xl font-extrabold tracking-tight text-white">PeopleCore</p>
        <div><h1 className="max-w-[15ch] text-4xl text-white md:text-6xl">From the first day to the last payslip.</h1>
          <p className="mt-5 max-w-[45ch] text-lg">Attendance, leave, reviews and pay for the whole company. Every amount shows how it was calculated.</p>
          <div className="mt-10 grid max-w-md gap-2" aria-hidden="true">{[[20, 50, '#a9d8e8'], [24, 46, '#a9d8e8'], [70, 30, '#e07fb2'], [18, 58, '#a9d8e8']].map(([l, w, c], i) => <div key={i} className="h-3 rounded-full bg-white/10"><div className="h-3 rounded-full" style={{ marginLeft: `${l}%`, width: `${w}%`, background: String(c) }} /></div>)}</div></div>
        <p className="text-sm">Demo version. All people and amounts here are made up.</p>
      </section>
      <section className="flex flex-col justify-center gap-6 bg-white p-8 md:p-14">
        <h2 className="text-2xl">Sign in</h2>
        <div className="max-w-sm"><Form key={chosen} action="Sign in" schema={z.object({ email: z.email('Enter your email address.'), password: z.string().min(1, 'Enter your password.') })}
          initial={{ email: `${chosen}@demo.test`, password: 'Demo@12345' }} fields={[{ name: 'email', label: 'Email', type: 'email' }, { name: 'password', label: 'Password', type: 'password' }]}
          onSave={async (v) => { await api('/auth/login', 'POST', v); cache.clear(); router.replace('/'); }} /></div>
        <div className="max-w-sm"><p className="mb-2">Try another role:</p><div className="flex flex-wrap gap-2">{demo.map(([label, id]) => <button key={id} aria-pressed={chosen === id} onClick={() => choose(id)} className="rounded border border-line px-3 py-1 text-ink aria-pressed:border-ink aria-pressed:bg-main-soft">{label}</button>)}</div></div>
      </section>
    </main>
  );
}
