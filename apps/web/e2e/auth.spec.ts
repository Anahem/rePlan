import fs from 'node:fs';
import { expect, request, test } from '@playwright/test';
import { CODES_FILE, E2E_ORIGIN } from './constants';
import { addSavedPasskey, addVirtualAuthenticator } from './webauthn';

const codes = () => JSON.parse(fs.readFileSync(CODES_FILE, 'utf8')) as string[];

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('API routes need a session', async () => {
    const api = await request.newContext({ baseURL: E2E_ORIGIN });
    expect((await api.get('/api/health')).status()).toBe(200);
    expect((await api.get('/api/auth/passkeys')).status()).toBe(401);
    expect(await (await api.get('/api/auth/state')).json()).toEqual({
      setupRequired: false,
      signedIn: false,
      needsPasskey: false,
    });
    await api.dispose();
  });

  test('signs in with the passkey (Face ID)', async ({ page }) => {
    await addSavedPasskey(page);
    await page.goto('/blocks');
    await page.getByRole('button', { name: 'Sign in with passkey' }).click();
    await expect(page.getByRole('heading', { name: 'Blocks' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();

    // Session survives a reload (httpOnly cookie).
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Blocks' })).toBeVisible();
    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === 'replan_session');
    expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict' });
  });

  test('a recovery code signs in once and forces a new passkey', async ({ page }) => {
    await addVirtualAuthenticator(page); // a new phone with no passkey for this site
    const [code] = codes();

    await page.goto('/');
    await page.getByRole('button', { name: 'Use a recovery code' }).click();
    await page.getByLabel('Recovery code').fill(code!);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByRole('heading', { name: 'Add a new passkey' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
    await page.getByRole('button', { name: 'Create passkey' }).click();
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

    await page.goto('/more/devices');
    await expect(page.getByRole('list', { name: 'Passkeys' }).getByRole('listitem')).toHaveCount(2);
    await expect(page.getByTestId('recovery-status')).toHaveText('9 of 10 unused');

    // Sign out, then the same code is refused.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in with passkey' })).toBeVisible();
    await page.getByRole('button', { name: 'Use a recovery code' }).click();
    await page.getByLabel('Recovery code').fill(code!);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('not valid or was already used');

    // The new passkey works, and sign-in returns to the page that was open.
    await page.getByRole('button', { name: 'Back to passkey sign-in' }).click();
    await page.getByRole('button', { name: 'Sign in with passkey' }).click();
    await expect(page.getByRole('heading', { name: 'Sign-in & devices' })).toBeVisible();
  });
});

test.describe('signed in', () => {
  test('lists devices and revokes another session', async ({ page, browser }) => {
    // A second device signs in.
    const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const otherPage = await other.newPage();
    await addSavedPasskey(otherPage);
    await otherPage.goto('/');
    await otherPage.getByRole('button', { name: 'Sign in with passkey' }).click();
    await expect(otherPage.getByRole('heading', { name: 'Today' })).toBeVisible();

    await page.goto('/more');
    await page.getByRole('link', { name: /Sign-in & devices/ }).click();
    await expect(page.getByRole('heading', { name: 'Sign-in & devices' })).toBeVisible();
    const sessions = page.getByRole('list', { name: 'Sessions' });
    await expect(sessions.getByText('This device')).toHaveCount(1);

    // Revoke every other session, including the second device's.
    const revoke = sessions.getByRole('button', { name: /^Revoke / });
    await expect(revoke.first()).toBeVisible();
    while ((await revoke.count()) > 0) {
      const before = await revoke.count();
      await revoke.first().click();
      await expect(revoke).toHaveCount(before - 1);
    }

    // The second device is signed out on its next request.
    await otherPage.reload();
    await expect(otherPage.getByRole('button', { name: 'Sign in with passkey' })).toBeVisible();
    await other.close();

    // This device is still signed in.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Sign-in & devices' })).toBeVisible();
  });

  test('regenerates recovery codes', async ({ page }) => {
    await page.goto('/more/devices');
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Make new recovery codes' }).click();
    await expect(page.getByRole('heading', { name: 'New recovery codes' })).toBeVisible();
    const fresh = await page.getByTestId('recovery-code').allTextContents();
    expect(fresh).toHaveLength(10);
    expect(fresh).not.toContain(codes()[1]);
    await page.getByLabel('I have saved these codes').check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('recovery-status')).toHaveText('10 of 10 unused');
    fs.writeFileSync(CODES_FILE, JSON.stringify(fresh));
  });
});
