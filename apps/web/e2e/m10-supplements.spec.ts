import { expect, test, type APIRequestContext } from '@playwright/test';
import { E2E_ORIGIN } from './constants';

// Supplements and cycle blocks with doses (DECISIONS.md #98). Uses its own items and tags,
// so the skincare specs that follow (which archive active blocks first) are unaffected.

const headers = { origin: E2E_ORIGIN };

async function post(request: APIRequestContext, url: string, data: unknown = {}) {
  const res = await request.post(url, { headers, data });
  expect(res.ok(), await res.text()).toBe(true);
  return res.json();
}

test('supplements and cycle: shared library, dose on Today, mark a session done', async ({
  page,
}) => {
  const request = page.request;
  const item = async (name: string, tags: string[]) =>
    (await post(request, '/api/library', { kind: 'supplement', name, tags })).id as string;
  const vitd = await item('Vitamin D3 M10', ['m10vit']);
  const omega = await item('Omega-3 M10', ['m10oil']);
  const compound = await item('Compound M10', ['m10cmp']);

  // The builder offers a dose field, and the supplement library for both kinds.
  await page.goto('/blocks/new?kind=supplements');
  await page.getByLabel('Name', { exact: true }).fill('Stack M10');
  await page.getByRole('button', { name: '+ Session on Mon' }).click();
  await page.getByLabel('Mon session 1 name').fill('Morning');
  await page.getByLabel('Mon session 1 slot 1 label').fill('Vitamin D');
  await page.getByRole('button', { name: 'Mon session 1 slot 1 default', exact: true }).click();
  await page
    .getByRole('list', { name: 'Mon session 1 slot 1 default options' })
    .getByRole('button', { name: /^Vitamin D3 M10/ })
    .click();
  await page.getByLabel('Mon session 1 slot 1 dose', { exact: true }).fill('2 capsules');
  await page.getByLabel('Mon session 1 slot 1 dose changes').fill('3: 1 capsule');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { name: 'Stack M10' })).toBeVisible();
  await expect(page.getByText('2 capsules; from week 3: 1 capsule')).toBeVisible();

  // Daily blocks through the API: a supplements stack and a cycle, both active at once.
  const daily = (kind: string, name: string, slots: unknown[]) => ({
    schema_version: 1,
    kind,
    name,
    duration: { weeks: 8 },
    schedule: { pattern: 'daily', sessions: [{ key: 'am', name: 'AM', slots }] },
  });
  for (const def of [
    daily('supplements', 'Daily M10', [
      { key: 'd', label: 'Vitamin D', tags: ['m10vit'], default: vitd, dose: '2 capsules' },
      { key: 'o', label: 'Omega-3', tags: ['m10oil'], default: omega, dose: '1 g' },
    ]),
    daily('cycle', 'Cycle M10', [
      { key: 'c', label: 'Compound', tags: ['m10cmp'], default: compound, dose: '250 mg' },
    ]),
  ]) {
    const b = await post(request, '/api/blocks', { definition: def });
    await post(request, `/api/blocks/${b.id}/activate`);
  }

  await page.goto('/');
  const supps = page.getByRole('region', { name: 'Supplements' });
  const cycle = page.getByRole('region', { name: 'Cycle' });
  await expect(cycle.getByTestId('slot-dose')).toHaveText('250 mg');
  await expect(supps.getByTestId('slot-dose')).toHaveText(['2 capsules', '1 g']);

  // One tap ticks every open step in the session.
  await supps.getByRole('button', { name: 'Mark all done' }).click();
  await expect(supps.getByTestId('slot-status')).toHaveText([/Done/, /Done/]);
  await expect(supps.getByRole('button', { name: 'Mark all done' })).toHaveCount(0);
  await expect(page.getByTestId('sync-status')).toHaveText('All changes synced');
  // The cycle is untouched.
  await expect(cycle.getByTestId('slot-status')).toHaveCount(0);
});
