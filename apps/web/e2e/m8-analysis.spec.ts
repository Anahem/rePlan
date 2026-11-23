import fs from 'node:fs';
import { expect, test } from '@playwright/test';

// Runs after the earlier specs in the shared database, which leave workout logs
// (M4), a skincare block with missed and swapped days (M5) and a metric (M6).

test('analysis: views and filters', async ({ page }) => {
  await page.goto('/analysis');
  await expect(page.getByRole('heading', { name: 'Analysis' })).toBeVisible();
  // Adherence is the first view: one chart per block with logs.
  await expect(page.getByRole('region', { name: /Skincare: Skin M5/ })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Weekly adherence for Skin M5' })).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Views' })
    .getByRole('button', { name: 'PRs' })
    .click();
  await expect(page).toHaveURL(/view=prs/);
  await expect(page.getByRole('region', { name: 'PRs' })).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Views' })
    .getByRole('button', { name: 'Metrics' })
    .click();
  await expect(page.getByRole('img', { name: 'Weight M6' })).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Views' })
    .getByRole('button', { name: 'Skincare' })
    .click();
  await expect(page.getByRole('table', { name: 'Product use' })).toContainText(/M5/);

  // A purpose tag nobody uses leaves nothing to show.
  await page
    .getByRole('navigation', { name: 'Views' })
    .getByRole('button', { name: 'Adherence' })
    .click();
  await page.getByLabel('Block').selectOption({ label: 'Skincare: Skin M5' });
  await expect(page).toHaveURL(/block=/);
  await expect(page.getByRole('region', { name: /^Skincare: Skin M5$/ })).toBeVisible();
});

test('export: downloads a ZIP once', async ({ page }) => {
  await page.goto('/more');
  await page.getByRole('link', { name: 'Export' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download export' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(
    /^replan-export-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.zip$/,
  );
  const file = await download.path();
  const head = fs.readFileSync(file).subarray(0, 2).toString('latin1');
  expect(head).toBe('PK');
  await expect(page.getByRole('status')).toContainText('The link works once');
});
