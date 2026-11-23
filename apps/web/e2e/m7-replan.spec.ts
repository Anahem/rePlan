import { expect, test } from '@playwright/test';
import { E2E_ORIGIN } from './constants';

// Runs after m6-journal.spec.ts in the shared database, which leaves the skincare
// block "Skin M5" active (with Gel M5 and Foam M5 as cleansers). The server runs
// with AI_MOCK=1: the stand-in AI swaps one upcoming slot.

const headers = { origin: E2E_ORIGIN };

interface Block {
  id: string;
  name: string;
  status: string;
  lockThrough: string | null;
}

test('replan: unreachable server locks nothing; send, review, accept', async ({ page }) => {
  const request = page.request;
  const blocks = (await (await request.get('/api/blocks')).json()) as Block[];
  const skin = blocks.find((b) => b.name === 'Skin M5' && b.status === 'active')!;
  expect(skin).toBeTruthy();
  const today = (await (await request.get('/api/today')).json()).today as string;
  // An extra session is a pending change of its own.
  const extra = await request.post('/api/logs', {
    headers,
    data: {
      id: '01KAB7M7EXTRA0000000000000',
      block_id: skin.id,
      date: today,
      slot_key: null,
      extra_session_name: 'Sheet mask',
      status: 'done',
      logged_at: new Date().toISOString(),
    },
  });
  expect(extra.ok(), await extra.text()).toBe(true);
  const lockOf = async () =>
    ((await (await request.get(`/api/blocks/${skin.id}`)).json()) as Block).lockThrough;
  const before = await lockOf();

  await page.goto('/');
  const button = page.getByRole('button', { name: /^Replan \(\d+\)$/ });
  await expect(button).toBeVisible();

  // Acceptance 10: the request never reaches the server, so nothing is locked.
  await page.route('**/api/replan', (route) => route.abort('internetdisconnected'));
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Send replan' });
  await expect(dialog).toContainText('Sheet mask');
  await dialog.getByRole('button', { name: 'Send' }).click();
  await expect(dialog.getByRole('alert')).toContainText('nothing is locked');
  expect(await lockOf()).toBe(before);
  await page.unroute('**/api/replan');

  // Sent for real: the 202 locks late logging through yesterday.
  await dialog.getByRole('button', { name: 'Send' }).click();
  await expect(page).toHaveURL(/\/replan\/[0-9A-Z]{26}$/);
  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  expect(await lockOf()).toBe(yesterday.toISOString().slice(0, 10));

  const card = page.getByRole('region', { name: 'Proposal for Skin M5' });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText('Mock: one swap.');
  await expect(card.getByRole('checkbox')).toBeChecked();
  await card.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(card.getByTestId('proposal-status')).toHaveText('Accepted');
  await expect(card).toContainText('1 applied.');

  // Nothing left to send; the button is gone.
  await page.goto('/');
  await expect(page.getByTestId('sync-status')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Replan \(/ })).toHaveCount(0);
});
