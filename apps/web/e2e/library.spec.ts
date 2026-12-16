import { expect, test, type Page } from '@playwright/test';

async function addItem(page: Page, name: string, tags: string) {
  await page.goto('/more/library');
  await page.getByRole('link', { name: '+ New' }).click();
  await expect(page).toHaveURL(/\/more\/library\/new/);
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Tags (comma-separated)').fill(tags);
  await page.getByRole('button', { name: 'Add to library' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test('library: create, search, edit, archive and merge', async ({ page }) => {
  await page.goto('/more');
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();

  await addItem(page, 'Hydrating Serum', 'Serum, Hyaluronic Acid');
  await page.getByLabel('Brand').fill('Brand A');
  await page.getByLabel('Aliases (comma-separated)').fill('HS');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByLabel('Tags (comma-separated)')).toHaveValue('hyaluronic-acid, serum');
  await expect(page.getByLabel('Brand')).toHaveValue('Brand A');

  await addItem(page, 'HA Serum', 'serum');
  await addItem(page, 'Gel Cleanser', 'cleanser');

  // A duplicate name is refused.
  await page.goto('/more/library/new');
  await page.getByLabel('Name').fill('hydrating-serum');
  await page.getByRole('button', { name: 'Add to library' }).click();
  await expect(page.getByRole('alert')).toContainText('already in the library');

  // Search by alias, filter by kind and tag.
  await page.goto('/more/library');
  const items = page.getByRole('list', { name: 'Library items' }).getByRole('link');
  await expect(items).toHaveCount(3);
  await page.getByLabel('Search library').fill('hs');
  await expect(items).toHaveText([/Hydrating Serum/]);
  await page.getByLabel('Search library').fill('');
  await page.getByRole('group', { name: 'Kind' }).getByRole('button', { name: 'Products' }).click();
  await expect(items).toHaveCount(3);
  await page
    .getByRole('group', { name: 'Tags' })
    .getByRole('button', { name: 'hyaluronic-acid' })
    .click();
  await expect(items).toHaveText([/Hydrating Serum/]);

  // Archive hides it; restore brings it back.
  await page.goto('/more/library');
  await page.getByRole('link', { name: /Gel Cleanser/ }).click();
  await page.getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByRole('button', { name: 'Restore from archive' })).toBeVisible();
  await page.goto('/more/library');
  await expect(items).toHaveCount(2);
  await page.getByLabel('Show archived only').check();
  await expect(items).toHaveText([/Gel Cleanser/]);

  // Merge the duplicate into the item that stays.
  await page.goto('/more/library');
  await page.getByRole('link', { name: /HA Serum/ }).click();
  await page.getByRole('button', { name: 'Merge into another item…' }).click();
  await page.getByLabel('Find item to keep').fill('hydrating');
  page.once('dialog', (d) => void d.accept());
  await page
    .getByRole('list', { name: 'Merge targets' })
    .getByRole('button', { name: 'Keep this' })
    .click();
  await expect(page.getByRole('heading', { name: 'Hydrating Serum' })).toBeVisible();
  await expect(page.getByLabel('Aliases (comma-separated)')).toHaveValue('HS, HA Serum');
  await page.goto('/more/library');
  await expect(items).toHaveText([/Hydrating Serum/]);
});
