import { z } from 'zod';
import type { FormField } from '@/components/ui';

// These checks help the person typing. The API checks everything again.
const need = (message: string, max = 200) => z.string().trim().min(1, message).max(max);
const date = z.iso.date('Choose a date.');
const blank = z.string().transform((v) => v || null);
const phone = z.string().trim().refine((v) => !v || /^\+?[\d\s()-]{8,20}$/.test(v), 'Enter a phone number with 8 to 15 digits.');
export const phoneSchema = z.object({ phone });
export const passwordSchema = z.object({ current: need('Enter your current password.'), next: z.string().min(10, 'Use at least 10 characters.') });

export const leaveSchema = z.object({ leaveTypeId: need('Choose a type of leave.'), startDate: date, endDate: date, halfDay: z.boolean(), reason: z.string().trim().max(500) })
  .refine((v) => v.endDate >= v.startDate, { path: ['endDate'], message: 'The last day cannot be before the first day.' })
  .refine((v) => !v.halfDay || v.startDate === v.endDate, { path: ['endDate'], message: 'A half day must start and end on the same day.' });
export const leaveFields = (types: { id: string; name: string }[]): FormField[] => [
  { name: 'leaveTypeId', label: 'Type of leave', type: 'select', options: types.map((t) => ({ value: t.id, label: t.name })) },
  { name: 'startDate', label: 'First day', type: 'date' }, { name: 'endDate', label: 'Last day', type: 'date', hint: 'Weekends and holidays inside these dates are not counted.' },
  { name: 'halfDay', label: 'Only half a day', type: 'checkbox' }, { name: 'reason', label: 'Reason (optional)', type: 'textarea' },
];
const time = z.string().regex(/^\d\d:\d\d/, 'Choose a time.').transform((t) => t.slice(0, 5));
export const correctionSchema = z.object({ workDate: date, clockIn: time, clockOut: time, reason: need('Write a short reason.', 500) });
export const correctionFields: FormField[] = [
  { name: 'workDate', label: 'Day the shift started', type: 'date' }, { name: 'clockIn', label: 'Started at', type: 'time' },
  { name: 'clockOut', label: 'Finished at', type: 'time', hint: 'For a night shift, choose the time on the next morning.' }, { name: 'reason', label: 'What went wrong?', type: 'textarea' },
];

type Option = { value: string; label: string };
export const roleOptions: Option[] = [['employee', 'Employee'], ['manager', 'Manager'], ['hr', 'HR officer'], ['payroll', 'Payroll'], ['admin', 'Admin']].map(([value, label]) => ({ value, label }));
export const personSchema = z.object({ name: need('Enter a name.'), title: need('Enter a job title.'), departmentId: blank, managerId: blank });
export const newPersonSchema = personSchema.extend({ email: z.string().trim().pipe(z.email('Enter a valid email address.')), phone, joinedOn: date, shiftId: need('Choose a shift.') });
export const personFields = (departments: Option[], managers: Option[]): FormField[] => [
  { name: 'name', label: 'Name' }, { name: 'title', label: 'Job title' },
  { name: 'departmentId', label: 'Department', type: 'select', options: [{ value: '', label: 'None' }, ...departments] }, { name: 'managerId', label: 'Manager', type: 'select', options: [{ value: '', label: 'None' }, ...managers] },
];
export const money = z.number('Enter an amount.').positive('Enter an amount above zero.');
export const partSchema = z.object({ name: need('Enter a name.', 80), kind: z.enum(['earning', 'deduction']), method: z.enum(['fixed', 'percent_of_basic']), value: z.number('Enter a number.').min(0, 'This cannot be below zero.'), maxAmount: z.number().min(0).optional().transform((v) => v ?? null), active: z.boolean() })
  .refine((v) => v.method === 'fixed' || v.value <= 100, { path: ['value'], message: 'A percentage cannot be above 100.' });
export const partFields: FormField[] = [
  { name: 'name', label: 'Name' }, { name: 'kind', label: 'Kind', type: 'select', options: [{ value: 'earning', label: 'Adds to pay' }, { value: 'deduction', label: 'Taken from pay' }] },
  { name: 'method', label: 'How it is worked out', type: 'select', options: [{ value: 'fixed', label: 'Fixed amount a month' }, { value: 'percent_of_basic', label: 'Percentage of basic pay' }] },
  { name: 'value', label: 'Amount or percentage', type: 'number' }, { name: 'maxAmount', label: 'Highest amount (optional)', type: 'number' }, { name: 'active', label: 'In use', type: 'checkbox' },
];
export { need, date };
