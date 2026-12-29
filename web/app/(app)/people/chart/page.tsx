'use client';
import Link from 'next/link';
import { Heading, Load } from '@/components/ui';

type Person = { id: string; name: string; title: string; managerId: string | null; department: string | null };
function Branch({ people, under }: { people: Person[]; under: string | null }) {
  const known = new Set(people.map((p) => p.id));
  const here = people.filter((p) => (under === null ? !p.managerId || !known.has(p.managerId) : p.managerId === under));
  if (!here.length) return null;
  return <ul className={under === null ? '' : 'ml-3 border-l-2 border-sky pl-5'}>{here.map((p) => <li key={p.id} className="py-1.5"><p><Link className="link" href={`/people/${p.id}`}>{p.name}</Link> <span>{p.title}</span></p><Branch people={people} under={p.id} /></li>)}</ul>;
}
export default function Chart() {
  return <><Heading title="Who reports to whom" /><div className="panel"><Load<{ data: Person[] }> path="/organization">{({ data }) => <Branch people={data} under={null} />}</Load></div></>;
}
