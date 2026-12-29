import '@fontsource-variable/schibsted-grotesk';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = { title: 'PeopleCore', description: 'Attendance, leave, payroll and people in one place' };
export default function Root({ children }: { children: ReactNode }) {
  return <html lang="en"><body><Providers>{children}</Providers></body></html>;
}
