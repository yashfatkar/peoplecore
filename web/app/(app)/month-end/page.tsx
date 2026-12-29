'use client';
import { useMutation } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Button, Heading, Problem, useMe } from '@/components/ui';
import { api, showMonth } from '@/lib/api';

type Plan = { id: string | null; period: string; state: string; plan: { reason: string; steps: { item: string; to: string; subject: string; body: string }[] }; results: string[] | null };
export default function MonthEnd() {
  const { data: me } = useMe();
  const [period, setPeriod] = useState(useSearchParams().get('period') ?? (() => { const d = new Date(); d.setDate(0); return d.toLocaleDateString('en-CA').slice(0, 7); })());
  const [plan, setPlan] = useState<Plan | null>(null);
  const check = useMutation({ mutationFn: () => api<Plan>('/assistant/month-end', 'POST', { period }), onSuccess: setPlan });
  const decide = useMutation({ mutationFn: (approve: boolean) => api(`/assistant/month-end/${plan!.id}/decision`, 'POST', { approve }), onSuccess: (r: any) => setPlan({ ...plan!, ...r }) });
  if (!me!.aiEnabled) return <Heading title="Month-end helper" note="The assistant is switched off. The payroll page still lists everything that is open." />;
  return <div className="max-w-3xl"><Heading title="Month-end helper" note="It looks for things that stop payroll and writes reminders. Nothing is sent until you approve." />
    <form className="mb-6 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); check.mutate(); }}><label className="font-semibold text-ink">Month<input type="month" required value={period} onChange={(e) => { setPeriod(e.target.value); setPlan(null); }} className="field mt-1 font-normal" /></label><Button type="submit" disabled={check.isPending}>{check.isPending ? 'Checking…' : 'Check this month'}</Button></form>
    <Problem error={check.error} />
    {plan && <section className="panel" aria-live="polite"><h2>{showMonth(plan.period)}</h2><p className="mt-1">{plan.plan.reason}</p>
      <ol className="mt-4 grid gap-3">{plan.plan.steps.map((s) => <li key={s.item} className="rounded-md bg-mist p-4"><p>To <b className="text-ink">{s.to}</b></p><p className="font-semibold text-ink">{s.subject}</p><p className="mt-1">{s.body}</p></li>)}</ol>
      {plan.state === 'waiting_approval' && <div className="mt-5 flex gap-2"><Button disabled={decide.isPending} onClick={() => decide.mutate(true)}>Approve and send</Button><Button look="plain" disabled={decide.isPending} onClick={() => decide.mutate(false)}>Do not send</Button></div>}
      {plan.state === 'rejected' && <p className="mt-4 font-semibold text-ink">Nothing was sent.</p>}
      {plan.state === 'completed' && <ul className="mt-4 list-disc pl-5 font-semibold text-good">{plan.results?.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      <Problem error={decide.error} /></section>}</div>;
}
