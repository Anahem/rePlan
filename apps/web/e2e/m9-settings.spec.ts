import { expect, test } from '@playwright/test';

// Runs after the M3–M8 specs in the shared database; puts the settings back at the end.

test('settings: change, save, and use them elsewhere', async ({ page }) => {
  await page.goto('/more');
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await expect(page.getByText(/Monthly cap £5\.00/)).toBeVisible();

  const save = page.getByRole('button', { name: /Save settings|Saved/ });
  await expect(save).toHaveText('Saved');
  await page.getByLabel('Day ends at').selectOption('4');
  await page.getByLabel('New purpose tag').fill('recomp');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByLabel('Workout time').fill('');
  await save.click();
  await expect(save).toHaveText('Saved');

  await page.reload();
  await expect(page.getByLabel('Day ends at')).toHaveValue('4');
  await expect(page.getByRole('list', { name: 'Purpose tags' })).toContainText('recomp');
  await expect(page.getByLabel('Workout time')).toHaveValue('');

  // The block builder offers the new tag.
  await page.goto('/blocks/new?kind=workout');
  await expect(page.locator('#purpose-tags option[value="recomp"]')).toHaveCount(1);

  // Put things back.
  await page.goto('/more/settings');
  await page.getByLabel('Day ends at').selectOption('3');
  await page.getByRole('button', { name: 'Remove recomp' }).click();
  await page.getByLabel('Workout time').fill('18:00');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
});
