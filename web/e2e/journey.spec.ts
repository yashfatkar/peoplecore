import { expect, test, type Page } from '@playwright/test';

const signIn = async (page: Page, role: string) => {
  await page.goto('/login');
  await page.getByRole('button', { name: role, exact: true }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /^Hello/ })).toBeVisible();
};
const signOut = (page: Page) => page.getByRole('button', { name: 'Sign out' }).click().then(() => page.waitForURL('**/login'));

test('an employee asks for leave, the manager approves, and pay stays private', async ({ page }) => {
  // A Monday far away and different in each run, so the test can be repeated.
  const d = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 5, 1 + (Math.floor(Date.now() / 1000) % 120)));
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  const day = d.toISOString().slice(0, 10), reason = `Test ${Date.now()}`;

  await signIn(page, 'Employee');
  await page.getByRole('link', { name: 'My leave', exact: true }).first().click();
  await page.getByRole('button', { name: 'Ask for leave' }).click();
  const box = page.getByRole('dialog');
  await box.getByLabel('Type of leave').selectOption({ label: 'Unpaid leave' });
  await box.getByLabel('First day').fill(day);
  await box.getByLabel('Last day').fill(day);
  await box.getByLabel('Reason (optional)').fill(reason);
  await box.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText(reason)).toBeVisible();
  await page.goto('/payroll');
  await expect(page.getByText('Your role does not allow this action.').first()).toBeVisible();

  await page.getByRole('link', { name: 'Assistant' }).click();
  await page.getByRole('button', { name: 'How is overtime paid?' }).click();
  await expect(page.getByText('1.5 times')).toBeVisible();
  await signOut(page);

  await signIn(page, 'Manager');
  await page.getByRole('link', { name: 'Approvals', exact: true }).click();
  await page.getByRole('article').filter({ hasText: reason }).getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(reason)).toHaveCount(0);
  await signOut(page);

  await signIn(page, 'Payroll');
  await page.getByRole('link', { name: 'Payroll', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Basic pay' })).toBeVisible();
});
