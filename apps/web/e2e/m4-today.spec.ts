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

const daily = (kind: string, name: string, sessions: unknown[]) => ({
  schema_version: 1,
  kind,
  name,
  purpose_tag: kind === 'workout' ? 'strength' : null,
  duration: { open_ended: true },
  schedule: { pattern: 'daily', sessions },
});

async function activate(request: APIRequestContext, definition: unknown) {
  const block = await post(request, '/api/blocks', { definition });
  await post(request, `/api/blocks/${block.id}/activate`);
  return block.id as string;
}

const slot = (page: Page, label: string) => page.getByRole('listitem', { name: label });

test('today: prefill, swap, extra session, and logging offline', async ({ page, context }) => {
  const request = page.request;
  for (const b of (await (await request.get('/api/blocks')).json()) as {
    id: string;
    status: string;
  }[]) {
    if (b.status === 'active') await post(request, `/api/blocks/${b.id}/archive`);
  }
  const squat = await item(request, 'exercise', 'Squat M4', ['quads']);
  const lunge = await item(request, 'exercise', 'Lunge M4', ['quads', 'single-leg']);
  await item(request, 'exercise', 'Split Squat M4', ['quads', 'single-leg']);
  const cleanser = await item(request, 'product', 'Cleanser M4', ['cleanser']);
  await item(request, 'staple', 'Greek yoghurt M4', ['protein']);

  // An earlier block logged the squat, then ended.
  const oldId = await activate(
    request,
    daily('workout', 'Old M4', [
      {
        key: 'legs',
        name: 'Legs',
        slots: [{ key: 'quads', label: 'Quads', tags: ['quads'], default: squat }],
      },
    ]),
  );
  const today = (await (await request.get('/api/today')).json()).date as string;
  await post(request, '/api/logs', {
    id: '01KAPN00000000000000000M41',
    block_id: oldId,
    date: today,
    session_key: 'legs',
    slot_key: 'quads',
    status: 'done',
    payload: { sets: [{ set_type: 'working', weight_kg: 100, reps: 5 }] },
    logged_at: new Date().toISOString(),
  });
  await post(request, `/api/blocks/${oldId}/archive`);

  const newId = await activate(
    request,
    daily('workout', 'New M4', [
      {
        key: 'legs',
        name: 'Legs',
        slots: [
          { key: 'quads', label: 'Quads', tags: ['quads'], default: squat },
          { key: 'single', label: 'Single leg', tags: ['quads', 'single-leg'], default: lunge },
        ],
      },
    ]),
  );
  const skinId = await activate(
    request,
    daily('skincare', 'Skin M4', [
      {
        key: 'pm',
        name: 'PM',
        slots: [{ key: 'cleanse', label: 'Cleanse', tags: ['cleanser'], default: cleanser }],
      },
    ]),
  );
  await activate(
    request,
    daily('diet', 'Diet M4', [
      {
        key: 'lunch',
        name: 'Lunch',
        slots: [{ key: 'main', label: 'Main', tags: [], guidance: 'Rice + protein' }],
      },
    ]),
  );

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  // Acceptance 6: amber prefill from the other block; nothing saved until Save.
  await slot(page, 'Legs Quads').getByRole('button', { name: 'Log' }).click();
  const sheet = page.getByRole('dialog', { name: 'Squat M4' });
  await expect(sheet.getByTestId('prefill-note')).toHaveAttribute('data-source', 'other_block');
  await expect(sheet.getByTestId('prefill-note')).toContainText('Old M4 (strength)');
  await expect(sheet.getByLabel('Set 1 kg')).toHaveAttribute('placeholder', '100');
  await expect(sheet.getByLabel('Set 1 kg')).toHaveValue('');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  const logsFor = async (blockId: string) => {
    const res = await (await request.get(`/api/today`)).json();
    return res.kinds.find((k: { block: { id: string } | null }) => k.block?.id === blockId).logs;
  };
  expect(await logsFor(newId)).toEqual([]);

  await slot(page, 'Legs Quads').getByRole('button', { name: 'Log' }).click();
  await sheet.getByRole('button', { name: 'Same as last' }).click();
  await expect(sheet.getByLabel('Set 1 kg')).toHaveValue('100');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(slot(page, 'Legs Quads').getByTestId('slot-status')).toHaveText(/Done/);

  // Swap the lunge for an exercise never logged: blank prefill.
  await slot(page, 'Legs Single leg').getByRole('button', { name: 'Swap' }).click();
  await page
    .getByRole('dialog', { name: 'Swap Lunge M4' })
    .getByRole('button', { name: /Split Squat M4/ })
    .click();
  const swapSheet = page.getByRole('dialog', { name: 'Split Squat M4' });
  await expect(swapSheet.getByTestId('prefill-note')).toHaveText('First time logging this.');
  await swapSheet.getByLabel('Set 1 kg').fill('40');
  await swapSheet.getByLabel('Set 1 Reps').fill('10');
  await swapSheet.getByRole('button', { name: 'Save' }).click();
  await expect(slot(page, 'Legs Single leg').getByTestId('slot-status')).toHaveText(/Swapped/);
  await expect(page.getByTestId('sync-status')).toHaveText('All changes synced');

  // Extra diet session with a staple quick-pick.
  const dietCard = page.getByRole('region', { name: 'Diet' });
  await dietCard.getByRole('button', { name: '+ Extra session' }).click();
  const extra = page.getByRole('dialog', { name: 'Extra session' });
  await extra.getByRole('button', { name: '+ Greek yoghurt M4' }).click();
  await extra.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('list', { name: 'Diet extra sessions' })).toContainText(
    'Snack · Greek yoghurt M4',
  );

  // Acceptance 15: log offline, reload offline, then sync once with no duplicates.
  await context.setOffline(true);
  await slot(page, 'PM Cleanse').getByRole('button', { name: 'Done' }).click();
  await expect(slot(page, 'PM Cleanse').getByTestId('slot-status')).toHaveText('Done · not synced');
  await expect(page.getByTestId('sync-status')).toHaveText('1 change waiting to sync (offline)');
  await page.reload();
  await expect(slot(page, 'PM Cleanse').getByTestId('slot-status')).toHaveText('Done · not synced');
  await context.setOffline(false);
  await expect(page.getByTestId('sync-status')).toHaveText('All changes synced', {
    timeout: 15_000,
  });
  await expect(slot(page, 'PM Cleanse').getByTestId('slot-status')).toHaveText('Done');
  const skinLogs = await logsFor(skinId);
  expect(skinLogs).toHaveLength(1);
  expect(skinLogs[0]).toMatchObject({ status: 'done', actualItemId: cleanser });
});
