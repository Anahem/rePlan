import { expect, test, type Page } from '@playwright/test';

async function addItem(page: Page, kind: string, name: string, tags: string) {
  await page.goto('/more/library');
  await page.getByRole('link', { name: '+ New' }).click();
  await expect(page).toHaveURL(/\/more\/library\/new/);
  await page.getByRole('combobox', { name: 'Kind' }).selectOption(kind);
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Tags (comma-separated)').fill(tags);
  await page.getByRole('button', { name: 'Add to library' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test('library: create, search, edit, archive and merge', async ({ page }) => {
  await page.goto('/more');
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();

  await addItem(page, 'exercise', 'Bulgarian Split Squat', 'Quadriceps, single leg');
  await page.getByLabel('One side at a time (reps per side)').check();
  await page.getByLabel('Movement pattern').selectOption('lunge');
  await page.getByLabel('Aliases (comma-separated)').fill('BSS');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByLabel('Tags (comma-separated)')).toHaveValue('quadriceps, single-leg');

  await addItem(page, 'exercise', 'RFE Split Squat', 'quadriceps');
  await addItem(page, 'product', 'Gel Cleanser', 'cleanser');

  // A duplicate name is refused.
  await page.goto('/more/library/new');
  await page.getByLabel('Name').fill('bulgarian split-squat');
  await page.getByRole('button', { name: 'Add to library' }).click();
  await expect(page.getByRole('alert')).toContainText('already in the library');

  // Search by alias, filter by kind and tag.
  await page.goto('/more/library');
  const items = page.getByRole('list', { name: 'Library items' }).getByRole('link');
  await expect(items).toHaveCount(3);
  await page.getByLabel('Search library').fill('bss');
  await expect(items).toHaveText([/Bulgarian Split Squat/]);
  await page.getByLabel('Search library').fill('');
  await page.getByRole('group', { name: 'Kind' }).getByRole('button', { name: 'Products' }).click();
  await expect(items).toHaveText([/Gel Cleanser/]);
  await page
    .getByRole('group', { name: 'Kind' })
    .getByRole('button', { name: 'Exercises' })
    .click();
  await page
    .getByRole('group', { name: 'Tags' })
    .getByRole('button', { name: 'single-leg' })
    .click();
  await expect(items).toHaveText([/Bulgarian Split Squat/]);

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
  await page.getByRole('link', { name: /RFE Split Squat/ }).click();
  await page.getByRole('button', { name: 'Merge into another item…' }).click();
  await page.getByLabel('Find item to keep').fill('bulgarian');
  page.once('dialog', (d) => void d.accept());
  await page
    .getByRole('list', { name: 'Merge targets' })
    .getByRole('button', { name: 'Keep this' })
    .click();
  await expect(page.getByRole('heading', { name: 'Bulgarian Split Squat' })).toBeVisible();
  await expect(page.getByLabel('Aliases (comma-separated)')).toHaveValue('BSS, RFE Split Squat');
  await page.goto('/more/library');
  await expect(items).toHaveText([/Bulgarian Split Squat/]);
});
