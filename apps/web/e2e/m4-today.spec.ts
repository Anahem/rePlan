import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_ORIGIN } from './constants';

// Runs after m3-blocks.spec.ts in the shared database: it archives whatever is
// active first, then builds its own blocks and items.

const headers = { origin: E2E_ORIGIN };

async function post(request: APIRequestContext, url: string, data: unknown = {}) {
  const res = await request.post(url, { headers, data });
  expect(res.ok(), await res.text()).toBe(true);
  return res.json();
}

async function item(request: APIRequestContext, kind: string, name: string, tags: string[]) {
  return (await post(request, '/api/library', { kind, name, tags })).id as string;
}

const daily = (name: string, sessions: unknown[]) => ({
  schema_version: 1,
  kind: 'skincare',
  name,
  duration: { open_ended: true },
  schedule: { pattern: 'daily', sessions },
});

async function activate(request: APIRequestContext, definition: unknown) {
  const block = await post(request, '/api/blocks', { definition });
  await post(request, `/api/blocks/${block.id}/activate`);
  return block.id as string;
}

const slot = (page: Page, label: string) => page.getByRole('listitem', { name: label });

test('today: done, swap, notes, extra session, and logging offline', async ({ page, context }) => {
  const request = page.request;
  for (const b of (await (await request.get('/api/blocks')).json()) as {
    id: string;
    status: string;
  }[]) {
    if (b.status === 'active') await post(request, `/api/blocks/${b.id}/archive`);
  }
  // Own tags, so the swap options are only these.
  const cleanser = await item(request, 'product', 'Cleanser M4', ['m4wash']);
  await item(request, 'product', 'Foam M4', ['m4wash']);
  const serum = await item(request, 'product', 'Serum M4', ['m4serum']);
  const cream = await item(request, 'product', 'Cream M4', ['m4cream']);
  await item(request, 'product', 'Clay Mask M4', ['m4mask']);

  const skinId = await activate(
    request,
    daily('Skin M4', [
      {
        key: 'am',
        name: 'AM',
        slots: [
          { key: 'cleanse', label: 'Cleanse', tags: ['m4wash'], default: cleanser },
          { key: 'serum', label: 'Serum', tags: ['m4serum'], default: serum },
        ],
      },
      {
        key: 'pm',
        name: 'PM',
        slots: [{ key: 'cream', label: 'Cream', tags: ['m4cream'], default: cream }],
      },
    ]),
  );
  const logsFor = async (blockId: string) => {
    const res = await (await request.get(`/api/today`)).json();
    return res.kinds.find((k: { block: { id: string } | null }) => k.block?.id === blockId).logs;
  };

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  // Done in one tap.
  await slot(page, 'AM Serum').getByRole('button', { name: 'Done' }).click();
  await expect(slot(page, 'AM Serum').getByTestId('slot-status')).toHaveText(/Done/);

  // Swap the cleanser: picking the alternative saves it.
  await slot(page, 'AM Cleanse').getByRole('button', { name: 'Swap' }).click();
  await page
    .getByRole('dialog', { name: 'Swap Cleanser M4' })
    .getByRole('button', { name: /Foam M4/ })
    .click();
  await expect(slot(page, 'AM Cleanse').getByTestId('slot-status')).toHaveText(/Swapped/);

  // Notes on an existing log are an edit (a new version).
  await slot(page, 'AM Serum').getByRole('button', { name: 'Edit' }).click();
  const sheet = page.getByRole('dialog', { name: 'Serum M4' });
  await sheet.getByLabel('Notes').fill('Slight tingle');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(slot(page, 'AM Serum')).toContainText('Slight tingle');
  await expect(page.getByTestId('sync-status')).toHaveText('All changes synced');

  // An extra session with a product from the library.
  const card = page.getByRole('region', { name: 'Skincare' });
  await card.getByRole('button', { name: '+ Extra session' }).click();
  const extra = page.getByRole('dialog', { name: 'Extra session' });
  await extra.getByLabel('Search the library').fill('Clay');
  await extra.getByRole('button', { name: 'Clay Mask M4' }).click();
  await extra.getByLabel('Notes').fill('10 minutes');
  await extra.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('list', { name: 'Skincare extra sessions' })).toContainText(
    'Mask · Clay Mask M4 · 10 minutes',
  );

  // Acceptance 15: log offline, reload offline, then sync once with no duplicates.
  await context.setOffline(true);
  await slot(page, 'PM Cream').getByRole('button', { name: 'Done' }).click();
  await expect(slot(page, 'PM Cream').getByTestId('slot-status')).toHaveText('Done · not synced');
  await expect(page.getByTestId('sync-status')).toHaveText('1 change waiting to sync (offline)');
  await page.reload();
  await expect(slot(page, 'PM Cream').getByTestId('slot-status')).toHaveText('Done · not synced');
  await context.setOffline(false);
  await expect(page.getByTestId('sync-status')).toHaveText('All changes synced', {
    timeout: 15_000,
  });
  await expect(slot(page, 'PM Cream').getByTestId('slot-status')).toHaveText('Done');
  const creamLogs = (await logsFor(skinId)).filter(
    (l: { slotKey: string | null }) => l.slotKey === 'cream',
  );
  expect(creamLogs).toHaveLength(1);
  expect(creamLogs[0]).toMatchObject({ status: 'done', actualItemId: cream });
});
