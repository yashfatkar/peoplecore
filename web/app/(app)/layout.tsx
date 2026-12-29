'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useEffect, type ReactNode } from 'react';
import { Button, Problem, useMe, Waiting } from '@/components/ui';
import { api, type ApiError } from '@/lib/api';
import { roleOptions } from '@/lib/schemas';

const groups: [string, [string, string, string?][]][] = [
  ['Me', [['/', 'My day'], ['/attendance', 'My attendance'], ['/leave', 'My leave'], ['/payslips', 'My payslips'], ['/reviews', 'Reviews'], ['/assistant', 'Assistant']]],
  ['Team', [['/approvals', 'Approvals', 'approval.decide'], ['/people', 'People'], ['/reports', 'Reports', 'report.read']]],
  ['Company', [['/policies', 'Policies'], ['/payroll', 'Payroll', 'payroll.read'], ['/month-end', 'Month-end helper', 'payroll.check'], ['/settings', 'Shifts and holidays', 'people.manage'], ['/jobs', 'Emails and jobs', 'jobs.manage'], ['/audit', 'Audit log', 'audit.read']]],
];
export default function Shell({ children }: { children: ReactNode }) {
  const { data: me, error } = useMe();
  const here = usePathname(), router = useRouter(), cache = useQueryClient();
  const signedOut = (error as ApiError | null)?.status === 401;
  useEffect(() => { if (signedOut) router.replace('/login'); }, [signedOut, router]);
  if (!me) return <main className="p-8">{error && !signedOut ? <Problem error={error} /> : <Waiting />}</main>;
  return (
    <div className="min-h-screen md:grid md:grid-cols-[15.5rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only">Skip to content</a>
      <aside className="flex min-w-0 flex-col border-line bg-white max-md:border-b md:sticky md:top-0 md:h-screen md:border-r">
        <div className="px-5 pb-3 pt-5"><p className="text-xl font-extrabold tracking-tight text-ink">PeopleCore</p><p className="text-sm">{me.orgName}</p></div>
        <nav aria-label="Main" className="relative flex overflow-x-auto px-3 pb-2 md:block md:flex-1 md:overflow-y-auto">{groups.map(([group, pages]) => <div key={group} className="flex md:mb-4 md:block"><p className="px-3 pb-1 text-sm text-quiet max-md:sr-only">{group}</p>{pages.filter(([, , p]) => !p || me.permissions.includes(p)).map(([href, label]) => {
          const active = href === '/' ? here === '/' : here.startsWith(href);
          return <Link key={href} href={href} aria-current={active ? 'page' : undefined} className="block whitespace-nowrap rounded-md px-3 py-1.5 text-ink hover:bg-mist aria-[current]:bg-main-soft aria-[current]:font-semibold aria-[current]:text-main">{label}</Link>;
        })}</div>)}</nav>
        <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3"><p className="min-w-0"><Link href="/account" className="font-semibold text-ink hover:underline">{me.name}</Link><span className="block text-sm">{roleOptions.find((r) => r.value === me.role)?.label}</span></p>
          <Button look="plain" className="whitespace-nowrap px-3 py-1" onClick={async () => { await api('/auth/logout', 'POST').catch(() => {}); router.replace('/login'); cache.clear(); }}>Sign out</Button></div>
      </aside>
      <main id="main" className="min-w-0 p-5 md:p-9"><Suspense fallback={<Waiting />}>{children}</Suspense></main>
    </div>
  );
}
