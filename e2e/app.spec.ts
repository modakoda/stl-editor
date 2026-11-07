import { expect, test, type Page } from '@playwright/test';

const fixture = new URL('../tests/fixtures/bracket-inches.stl', import.meta.url).pathname;

// tests in a file run one at a time, so one list per test is enough
let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text())));
  await page.goto('/');
  await page.waitForFunction(() => '__stlEditorReady' in window);
});

// any uncaught error or console error fails the test
test.afterEach(() => expect(errors).toEqual([]));

const bodies = (page: Page) => page.getByRole('listbox', { name: 'Bodies' });
const properties = (page: Page) => page.locator('aside.right');

test('starts with an empty project', async ({ page }) => {
  await expect(bodies(page)).toContainText('No bodies yet');
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
});

test('creates a box with exact dimensions, then undoes and redoes it', async ({ page }) => {
  await page.getByRole('button', { name: 'Box', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Box' });
  await dialog.getByRole('textbox', { name: 'Width (X)' }).fill('30');
  await dialog.getByRole('textbox', { name: 'Height (Z)' }).fill('5 * 2');
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(dialog).toBeHidden();

  await expect(bodies(page).getByRole('option')).toHaveCount(1);
  await expect(bodies(page)).toContainText('Box');
  await expect(properties(page)).toContainText('30.000 mm × 20.000 mm × 10.000 mm');
  await expect(properties(page)).toContainText('6000.000 mm³');
  await expect(page.getByRole('listbox', { name: 'Timeline steps' })).toContainText('Create Box');

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(bodies(page)).toContainText('No bodies yet');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(bodies(page).getByRole('option')).toHaveCount(1);
});

test('imports an STL in inches and shows it in display units', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await (await chooser).setFiles(fixture);

  const dialog = page.getByRole('dialog', { name: 'Import bracket-inches.stl' });
  await dialog.getByRole('combobox', { name: 'File units' }).selectOption('in');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog).toBeHidden();

  await expect(bodies(page)).toContainText('bracket-inches');
  await expect(properties(page)).toContainText('82.550 mm × 25.400 mm × 12.700 mm');
  await expect(properties(page)).toContainText(/Shells\s*2/);

  await page.getByRole('combobox', { name: 'Display units' }).selectOption('in');
  await expect(properties(page)).toContainText('3.2500 in × 1.0000 in × 0.5000 in');
});
