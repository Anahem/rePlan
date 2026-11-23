import { expect, test } from '@playwright/test';

// Runs after m5-time.spec.ts in the shared database, which leaves an active
// skincare block ("Skin M5").

/** A 96 × 64 JPEG with camera make and GPS EXIF (about 51.5074, -0.1278). */
const PHOTO = Buffer.from(
  '/9j/4QFORXhpZgAASUkqAAgAAAAJAA8BAgAIAAAAigAAABABAgAEAAAARTJFABIBAwABAAAAAQAAABoBBQABAAAAegAAABsBBQABAAAAggAAACgBAwABAAAAAgAAABMCAwABAAAAAQAAAGmHBAABAAAAkgAAACWIBAABAAAA4AAAAAAAAAA4YwAA6AMAADhjAADoAwAAVGVzdENhbQAGAACQBwAEAAAAMDIxMAGRBwAEAAAAAQIDAACgBwAEAAAAMDEwMAGgAwABAAAA//8AAAKgBAABAAAAYAAAAAOgBAABAAAAQAAAAAAAAAAEAAEAAgACAAAATgAAAAIABQADAAAALgEAAAMAAgACAAAAVwAAAAQABQADAAAAFgEAAAAAAAAAAAAAAQAAAAcAAAABAAAAmQ8AAGQAAAAzAAAAAQAAAB4AAAABAAAAVgoAAGQAAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABAAGADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwC0BFVwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH//2Q==',
  'base64',
);

test('metrics: define, log from Today, edit, see on the timeline', async ({ page }) => {
  await page.goto('/more/metrics');
  await page.getByRole('button', { name: '+ New metric' }).click();
  await page.getByLabel('Name').fill('Weight M6');
  await page.getByLabel('Unit (optional)').fill('kg');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('list', { name: 'Metrics' })).toContainText('Weight M6');

  await page.goto('/');
  await page.getByRole('button', { name: 'Log metric' }).click();
  const sheet = page.getByRole('dialog', { name: 'Log metric' });
  await sheet.getByLabel('Metric').selectOption({ label: 'Weight M6' });
  await sheet.getByLabel('Weight M6 (kg)').fill('72.4');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('sync-status')).toHaveText('All changes synced');

  await page.goto('/more/metrics');
  await page.getByRole('link', { name: /Weight M6/ }).click();
  const entries = page.getByRole('list', { name: 'Entries' });
  await expect(entries).toContainText('72.4 kg');
  await entries.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Weight M6 (kg)').fill('72.1');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(entries).toContainText('72.1 kg');
  await expect(entries).not.toContainText('72.4 kg');
  // The edit syncs before the timeline loads, so the timeline reads the new version.
  await expect(entries).not.toContainText('not synced');

  await page.goto('/timeline');
  await expect(page.getByRole('main')).toContainText('Weight M6 72.1 kg');
});

test('journal: post with a photo; it uploads stripped, with rounded coordinates', async ({
  page,
}) => {
  await page.goto('/journal/new');
  await expect(page.getByLabel('Block')).toContainText('Skin M5');
  await page.getByLabel('Block').selectOption({ label: 'Skincare: Skin M5' });
  await page.getByLabel('Text').fill('Week 1 skin check');
  await page.getByLabel('Add photos').setInputFiles({
    name: 'skin.jpg',
    mimeType: 'image/jpeg',
    buffer: PHOTO,
  });
  await expect(page.getByRole('list', { name: 'Photos to post' }).getByRole('img')).toHaveCount(1);
  await page.getByRole('button', { name: 'Post' }).click();

  await expect(page).toHaveURL(/\/timeline$/);
  const card = page.getByText('Week 1 skin check');
  await expect(card).toBeVisible();
  // The upload finishes in the background and the thumbnail replaces the badge.
  await expect(page.getByTestId('upload-pending')).toHaveCount(0, { timeout: 15_000 });
  const thumb = page.getByRole('img', { name: 'Journal photo' });
  await expect(thumb).toHaveAttribute('src', /\/api\/photos\/[0-9A-Z]{26}\/thumb$/);

  const res = await page.request.get('/api/timeline?only=photos');
  const days = (await res.json()).days as {
    items: {
      post: {
        photos: { id: string; latRounded: number; lngRounded: number; uploadStatus: string }[];
      };
    }[];
  }[];
  const photo = days[0]!.items[0]!.post.photos[0]!;
  expect(photo).toMatchObject({ uploadStatus: 'uploaded', latRounded: 51.51, lngRounded: -0.13 });
  const file = await page.request.get(`/api/photos/${photo.id}`);
  expect(file.headers()['content-type']).toBe('image/jpeg');
  const bytes = await file.body();
  expect(bytes.includes(Buffer.from('TestCam'))).toBe(false);
  expect(bytes.includes(Buffer.from('Exif'))).toBe(false);

  // Filters: photos only shows the post; workout shows nothing from it.
  await page.getByLabel('Show').selectOption('photos');
  await expect(page.getByText('Week 1 skin check')).toBeVisible();
  await page.getByLabel('Kind').selectOption('workout');
  await expect(page.getByText('Week 1 skin check')).toHaveCount(0);
});
