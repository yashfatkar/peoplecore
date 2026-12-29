'use client';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { Act, FormButton, Heading, Load, Tag, useCan, useMe } from '@/components/ui';
import { api } from '@/lib/api';
import { need } from '@/lib/schemas';

type Review = { id: string; cycle: string; goals: string; status: string; employeeId: string; employee: string; reviewerId: string; reviewer: string; selfText: string | null; selfRating: number | null; managerText: string | null; managerRating: number | null };
const ratings = [['5', '5, far above the goals'], ['4', '4, above the goals'], ['3', '3, met the goals'], ['2', '2, met some goals'], ['1', '1, did not meet the goals']].map(([value, label]) => ({ value, label }));
const part = z.object({ text: need('Write a few words.', 3000), rating: z.string().transform(Number) });
function Words({ who, text, rating }: { who: string; text: string | null; rating: number | null }) {
  return <div><p className="font-semibold text-ink">{who}{rating ? `: ${rating} of 5` : ''}</p><p className="mt-1 whitespace-pre-line">{text ?? 'Not written yet.'}</p></div>;
}
export default function Reviews() {
  const { data: me } = useMe();
  const can = useCan();
  const { data: people } = useQuery<any>({ queryKey: ['/employees', 'all'], queryFn: () => api('/employees?pageSize=100'), enabled: can('review.manage') });
  return <><Heading title="Reviews" note="First you write your part, then your manager writes theirs and shares it with you.">
      {can('review.manage') && people && <FormButton label="Start a review" schema={z.object({ employeeId: need('Choose a person.'), cycle: need('Enter a name for this review.', 50), goals: need('Write the goals.', 2000) })}
        fields={[{ name: 'employeeId', label: 'Person', type: 'select', options: people.data.filter((p: any) => p.id !== me!.id && p.managerId && (me!.role !== 'manager' || p.managerId === me!.id)).map((p: any) => ({ value: p.id, label: p.name })) }, { name: 'cycle', label: 'Period, for example 2027 first half' }, { name: 'goals', label: 'Goals', type: 'textarea' }]} action="Start review" onSave={(v) => api('/reviews', 'POST', v)} />}</Heading>
    <Load<{ data: Review[] }> path="/reviews">{({ data }) => data.length === 0 ? <p className="panel">No reviews yet.</p> : <div className="grid gap-4">{data.map((r) => {
      const mine = r.employeeId === me!.id, turn = (mine && r.status === 'self_review') || (r.reviewerId === me!.id && r.status === 'manager_review');
      return <article key={r.id} className="panel"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2>{mine ? r.cycle : `${r.employee}, ${r.cycle}`}</h2><p className="mt-1">Goals: {r.goals}</p></div><Tag>{r.status === 'acknowledged' ? 'completed' : r.status}</Tag></div>
        <div className="mt-4 grid gap-4 border-t border-line pt-4 md:grid-cols-2"><Words who={mine ? 'Your words' : r.employee} text={r.selfText} rating={r.selfRating} /><Words who={`${r.reviewer}, manager`} text={r.managerText} rating={r.managerRating} /></div>
        <div className="mt-4">{turn && <FormButton label={mine ? 'Write my part' : 'Write and share'} schema={part} initial={{ rating: '3' }} fields={[{ name: 'text', label: 'How did it go?', type: 'textarea' }, { name: 'rating', label: 'Rating', type: 'select', options: ratings }]} action={mine ? 'Send to my manager' : 'Share with the person'} onSave={(v) => api(`/reviews/${r.id}/next`, 'POST', v)} />}
          {mine && r.status === 'shared' && <Act look="main" run={() => api(`/reviews/${r.id}/next`, 'POST', {})}>I have read this</Act>}</div></article>;
    })}</div>}</Load></>;
}
