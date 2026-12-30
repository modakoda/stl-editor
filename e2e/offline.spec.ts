import { expect, test } from '@playwright/test';

test('works offline after a single visit', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  // don't lean on the browser's HTTP cache, which expires
  await (await context.newCDPSession(page)).send('Network.clearBrowserCache');
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => '__stlEditorReady' in window);

  // creating and cutting bodies needs the geometry kernel (WASM), which loads on demand
  await page.getByRole('button', { name: 'Box', exact: true }).click();
  await page.getByRole('dialog', { name: 'Create Box' }).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByRole('listbox', { name: 'Bodies' }).getByRole('option')).toHaveCount(1);
  expect(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => r.name.endsWith('.wasm')))).toBe(true);
});
