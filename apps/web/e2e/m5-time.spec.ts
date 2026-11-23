import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_ORIGIN } from './constants';

// Runs after m4-today.spec.ts in the shared database: it archives whatever is
// active first, then builds its own block and items.

const headers = { origin: E2E_ORIGIN };

async function post(request: APIRequestContext, url: string, data: unknown = {}) {
  const res = await request.post(url, { headers, data });
  expect(res.ok(), await res.text()).toBe(true);
  return res.json();
}

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const slot = (page: Page, label: string) => page.getByRole('listitem', { name: label });

test('time rules: missed day, late log, default-change prompt, pause and resume', async ({
  page,
}) => {
  const request = page.request;
  for (const b of (await (await request.get('/api/blocks')).json()) as {
    id: string;
    status: string;
  }[]) {
    if (b.status === 'active') await post(request, `/api/blocks/${b.id}/archive`);
  }
  const gel = (await post(request, '/api/library', {
    kind: 'product',
    name: 'Gel M5',
    tags: ['cleanser'],
  })) as { id: string };
  const foam = (await post(request, '/api/library', {
    kind: 'product',
    name: 'Foam M5',
    tags: ['cleanser'],
  })) as { id: string };

  const today = (await (await request.get('/api/today')).json()).today as string;
  const block = await post(request, '/api/blocks', {
    definition: {
      schema_version: 1,
      kind: 'skincare',
      name: 'Skin M5',
      duration: { open_ended: true },
      schedule: {
        pattern: 'daily',
        sessions: [
          {
            key: 'pm',
            name: 'PM',
            slots: [{ key: 'cleanse', label: 'Cleanse', tags: ['cleanser'], default: gel.id }],
          },
        ],
      },
    },
  });
  const blockId = block.id as string;
  await post(request, `/api/blocks/${blockId}/activate`, { start_date: addDays(today, -4) });

  // Two late swaps to the foam (SPEC §5.5): the days before are filled in late.
  for (const [i, n] of [-4, -3].entries()) {
    await post(request, '/api/logs', {
      id: `01KAPN00000000000000000M5${i}`,
      block_id: blockId,
      date: addDays(today, n),
      session_key: 'pm',
      slot_key: 'cleanse',
      status: 'swapped',
      actual_item_id: foam.id,
      payload: {},
      logged_at: new Date().toISOString(),
    });
  }

  // Two days ago nobody logged, so the day close marked it missed (SPEC §5.4).
  await page.goto(`/?date=${addDays(today, -2)}`);
  await expect(page.getByRole('heading', { name: 'Backfill' })).toBeVisible();
  const row = slot(page, 'PM Cleanse');
  await expect(row.getByTestId('slot-status')).toHaveText('Missed');

  // A late swap fills it, and is the third swap in a row: the prompt comes up (SPEC §5.9).
  await row.getByRole('button', { name: 'Swap' }).click();
  await page
    .getByRole('dialog', { name: 'Swap Gel M5' })
    .getByRole('button', { name: /Foam M5/ })
    .click();
  await expect(row.getByTestId('slot-status')).toHaveText(/Late/);
  await expect(page.getByTestId('sync-status')).toHaveText('All changes synced');

  await page.goto('/');
  const prompt = page.getByRole('group', { name: 'Change the default?' });
  await expect(prompt).toContainText('Foam M5');
  await expect(prompt).toContainText('3 times in a row');
  await prompt.getByRole('button', { name: 'Yes' }).click();
  await expect(prompt).toHaveCount(0);

  await page.goto(`/blocks/${blockId}`);
  await expect(page.getByRole('main')).toContainText('Default changed');

  // Pause from today, then resume (SPEC §5.10).
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.getByLabel('Reason (optional)').fill('Travel');
  await page.getByRole('button', { name: 'Pause block' }).click();
  await expect(page.getByTestId('block-pause')).toContainText('Travel');

  await page.goto('/');
  const banner = page.getByRole('status', { name: 'Skincare pause' });
  await expect(banner).toContainText('Paused');
  await banner.getByRole('button', { name: 'Resume' }).click();
  await expect(banner).toHaveCount(0);
});
