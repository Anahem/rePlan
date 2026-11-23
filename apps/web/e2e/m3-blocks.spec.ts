import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from './constants';

// Every spec shares one database. This file is named to run after library.spec.ts,
// whose item counts it would otherwise change, and it creates its own items.

async function createItem(page: Page, name: string, tags: string[]): Promise<string> {
  const res = await page.request.post('/api/library', {
    headers: { origin: E2E_ORIGIN },
    data: { kind: 'exercise', name, tags, data: { log_type: 'weight_reps', per_side: false } },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

const status = (page: Page) => page.getByTestId('block-status');

test('blocks: build, activate, refuse a second, queue, edit, export, archive', async ({ page }) => {
  const legPress = await createItem(page, 'Leg Press', ['quads', 'compound']);
  await createItem(page, 'Romanian Deadlift', ['hamstrings']);

  // Build a workout block in the builder.
  await page.goto('/blocks');
  await page.getByRole('link', { name: '+ New block' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Hypertrophy E2E');
  await page.getByLabel('Purpose tag').fill('hypertrophy');
  await page.getByLabel('Weeks').fill('10');
  await page.getByRole('button', { name: '+ Session on Mon' }).click();
  await page.getByLabel('Mon session 1 name').fill('Legs');
  await page.getByLabel('Mon session 1 slot 1 label').fill('Quads');
  await page.getByLabel('Mon session 1 slot 1 tags').fill('quads');
  await page.getByLabel('Mon session 1 slot 1 tags').press('Enter');
  await expect(page.getByRole('button', { name: 'Remove tag quads' })).toBeVisible();
  await page
    .getByLabel('Mon session 1 slot 1 default', { exact: true })
    .selectOption({ label: 'Leg Press' });
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page.getByRole('heading', { name: 'Hypertrophy E2E' })).toBeVisible();
  await expect(status(page)).toContainText('Draft');
  await expect(page.getByText('Quads:')).toBeVisible();
  await expect(page.getByText('Leg Press', { exact: true })).toBeVisible();
  const firstUrl = page.url();

  // Activate it from today.
  await page.getByRole('button', { name: 'Activate' }).click();
  await expect(status(page)).toContainText('Active');

  // A second workout block cannot be active at the same time (acceptance 3).
  const second = await page.request.post('/api/blocks', {
    headers: { origin: E2E_ORIGIN },
    data: {
      definition: {
        schema_version: 1,
        kind: 'workout',
        name: 'Strength E2E',
        duration: { weeks: 4 },
        schedule: {
          pattern: 'daily',
          sessions: [
            {
              key: 'main',
              name: 'Main',
              slots: [{ key: 'q', label: 'Quads', tags: ['quads'], default: legPress }],
            },
          ],
        },
      },
    },
  });
  expect(second.status()).toBe(201);
  const secondId = ((await second.json()) as { id: string }).id;
  await page.goto(`/blocks/${secondId}`);
  await page.getByRole('button', { name: 'Activate' }).click();
  await expect(page.getByRole('alert')).toContainText('is the active workout block');

  // Queue it after the active block instead.
  await page.getByRole('button', { name: 'Queue after Hypertrophy E2E' }).click();
  await expect(status(page)).toContainText('Queued');

  // Edit the active block: a new revision.
  await page.goto(firstUrl);
  await page.getByRole('link', { name: 'Edit' }).click();
  await page.getByRole('textbox', { name: 'Rules' }).fill('No legs on two consecutive days');
  await page.getByRole('button', { name: 'Save revision' }).click();
  await expect(page.getByRole('combobox', { name: 'Revision' })).toHaveValue('2');
  await expect(page.getByText('No legs on two consecutive days')).toBeVisible();

  // Export v1 as JSON with names.
  await page.getByRole('combobox', { name: 'Revision' }).selectOption('1');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON (v1)' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('hypertrophy-e2e-v1.json');
  const exported = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(exported.schedule.days.mon[0].slots[0].default).toBe('Leg Press');
  expect(exported.rules).toEqual([]);

  // Archive it: the queued block takes over.
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Archive' }).click();
  await expect(status(page)).toContainText('Archived');
  await page.goto(`/blocks/${secondId}`);
  await expect(status(page)).toContainText('Active');

  // Re-run the archived block as a new draft.
  await page.goto(firstUrl);
  await page.getByRole('button', { name: 'Re-run latest' }).click();
  await expect(status(page)).toContainText('Draft');
  await expect(page.getByText('Re-run of an earlier block')).toBeVisible();

  // The list groups by kind and status.
  await page.goto('/blocks');
  await expect(page.getByRole('list', { name: 'Workout active' })).toContainText('Strength E2E');
  await expect(page.getByRole('list', { name: 'Workout drafts' })).toContainText('Hypertrophy E2E');
  await expect(page.getByRole('list', { name: 'Workout archived' })).toContainText(
    'Hypertrophy E2E',
  );
});

const importJson = (defaultName: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    schema_version: 1,
    kind: 'workout',
    name: 'Imported E2E',
    duration: { weeks: 6 },
    schedule: {
      pattern: 'weekly',
      days: {
        mon: [
          {
            key: 'legs',
            name: 'Legs',
            slots: [
              {
                key: 'hams',
                label: 'Hamstrings',
                tags: ['hamstrings'],
                default: defaultName,
                ...extra,
              },
            ],
          },
        ],
        tue: [],
        wed: [],
        thu: [],
        fri: [],
        sat: [],
        sun: [],
      },
    },
    rules: [],
  });

test('import: dosage refused, misspelt name mapped to an alias', async ({ page }) => {
  await page.goto('/more');
  await page.getByRole('link', { name: 'Import' }).click();

  // Acceptance 1: dosage fields are refused with their path.
  await page
    .getByRole('textbox', { name: 'Block JSON' })
    .fill(importJson('Romanian Deadlift', { weight: 100 }));
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('list', { name: 'Import errors' })).toContainText(
    'schedule.days.mon.0.slots.0.weight',
  );

  // Acceptance 2: a misspelt name gets a suggestion; mapping saves it as an alias.
  await page.getByRole('textbox', { name: 'Block JSON' }).fill(importJson('Romainan Deadlift'));
  await page.getByRole('button', { name: 'Preview' }).click();
  const unmatched = page.getByRole('list', { name: 'Unmatched names' });
  await expect(unmatched).toContainText('Romainan Deadlift');
  await expect(page.getByRole('combobox', { name: 'Map "Romainan Deadlift" to' })).toHaveValue(
    /.+/,
  );
  await expect(
    page.getByRole('combobox', { name: 'Map "Romainan Deadlift" to' }).locator('option:checked'),
  ).toHaveText(/Romanian Deadlift/);
  await page.getByRole('button', { name: 'Import as draft' }).click();

  await expect(page.getByRole('heading', { name: 'Imported E2E' })).toBeVisible();
  await expect(status(page)).toContainText('Draft');
  await expect(page.getByText('Romanian Deadlift', { exact: true })).toBeVisible();

  // Re-importing the same spelling now matches the alias: nothing unmatched.
  await page.goto('/more/import');
  await page.getByRole('textbox', { name: 'Block JSON' }).fill(importJson('Romainan Deadlift'));
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('button', { name: 'Import as draft' })).toBeEnabled();
  await expect(page.getByRole('list', { name: 'Unmatched names' })).toHaveCount(0);
});
