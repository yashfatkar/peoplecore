import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** Departments, shifts and possible managers for the HR forms. */
export const useChoices = (on: boolean) => useQuery({ queryKey: ['choices'], enabled: on, queryFn: async () => {
  const [d, s, p] = await Promise.all([api('/departments'), api('/shifts'), api('/employees?pageSize=100')]);
  const pick = (rows: any[]) => rows.map((r) => ({ value: r.id as string, label: r.name as string }));
  return { departments: pick(d.data), shifts: pick(s.data), managers: pick(p.data.filter((x: any) => ['manager', 'hr', 'admin'].includes(x.role) && !['leaving', 'left'].includes(x.status))) };
} });
