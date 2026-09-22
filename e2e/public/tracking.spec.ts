import { expect, test } from '@playwright/test';

test('customer can view a capability-linked order on a tablet without signing in', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.route('**/api/tracking/order/**', route => route.fulfill({ json: { data: {
    orderNumber: 'ORD-2026-0042', status: 'IN_PRODUCTION', dueDate: null,
    createdAt: '2026-09-22T12:00:00Z', organization: { name: 'Print Shop', logoUrl: null },
    history: [{ toStatus: 'APPROVED', createdAt: '2026-09-21T12:00:00Z' }],
  } } }));
  await page.goto('/track/test-token');
  await expect(page.getByRole('heading', { name: 'Order ORD-2026-0042' })).toBeVisible();
  await expect(page.getByText('In Production')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('expired tracking link gives a clear mobile recovery message', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/api/tracking/order/**', route => route.fulfill({ status: 404, json: { error: 'Not found' } }));
  await page.goto('/track/expired-token');
  await expect(page.getByRole('heading', { name: 'Tracking link unavailable' })).toBeVisible();
  await expect(page.getByText('Ask the shop for a new tracking link.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('public status page reports only health that the server checked', async ({ page }) => {
  await page.route('**/api/health', route => route.fulfill({ json: { database: 'healthy', redis: 'degraded', timestamp: Date.now(), uptime: 25 } }));
  await page.goto('/status');
  await expect(page.getByRole('status')).toHaveText('Service available');
  await expect(page.getByText('degraded')).toBeVisible();
  await expect(page.getByText('Payment, email, authentication, and object storage are not covered by this check.')).toBeVisible();
});
