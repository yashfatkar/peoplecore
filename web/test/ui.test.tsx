import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { bar } from '@/components/strip';
import { Form } from '@/components/ui';
import { api, ApiError, rupees } from '@/lib/api';
import { correctionFields, correctionSchema, leaveSchema, partSchema } from '@/lib/schemas';

afterEach(() => vi.unstubAllGlobals());
const show = (onSave: (v: any) => Promise<unknown>) => render(<QueryClientProvider client={new QueryClient()}><Form action="Send request" schema={correctionSchema} fields={correctionFields} initial={{ workDate: '2026-12-28', clockIn: '22:00', clockOut: '06:00' }} onSave={onSave} /></QueryClientProvider>);

test('the form explains mistakes and does not send them', async () => {
  const save = vi.fn();
  show(save);
  await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect(screen.getByText('Write a short reason.')).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});
test('the form sends clean values and shows a server problem', async () => {
  const save = vi.fn().mockRejectedValue(new ApiError(409, 'MONTH_CLOSED', 'Payroll for this month is already approved.'));
  show(save);
  await userEvent.type(screen.getByLabelText('What went wrong?'), ' Forgot ');
  await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('already approved'));
  expect(save.mock.calls[0][0]).toEqual({ workDate: '2026-12-28', clockIn: '22:00', clockOut: '06:00', reason: 'Forgot' });
});
test('leave dates and percentages are checked before sending', () => {
  const leave = { leaveTypeId: 'x', startDate: '2027-01-10', endDate: '2027-01-09', halfDay: false, reason: '' };
  expect(leaveSchema.safeParse(leave).success).toBe(false);
  expect(leaveSchema.safeParse({ ...leave, endDate: '2027-01-11', halfDay: true }).success).toBe(false);
  expect(partSchema.safeParse({ name: 'x', kind: 'deduction', method: 'percent_of_basic', value: 101, active: true }).success).toBe(false);
});
test('an ended session is renewed once, even for calls made together', async () => {
  let renewed = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/auth/refresh')) { await new Promise((r) => setTimeout(r, 10)); renewed++; return new Response('{}'); }
    return renewed ? new Response('{"ok":true}') : new Response('{}', { status: 401 });
  });
  expect(await Promise.all([api('/a'), api('/b')])).toEqual([{ ok: true }, { ok: true }]);
  expect(renewed).toBe(1);
});
test('money uses Indian commas, and a night shift runs into the next day', () => {
  expect(rupees(1234567.5)).toBe('₹12,34,567.50');
  expect(bar('22:00', '06:00')).toEqual({ start: 1320, end: 1800 });
});
