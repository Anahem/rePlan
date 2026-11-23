import fs from 'node:fs';
import path from 'node:path';
import { expect, test as setup } from '@playwright/test';
import { AUTH_STATE_FILE, CODES_FILE, CREDENTIAL_FILE, E2E_SETUP_TOKEN } from './constants';
import { addVirtualAuthenticator, getCredentials } from './webauthn';

setup('first run: setup token, passkey, recovery codes', async ({ page }) => {
  const authenticator = await addVirtualAuthenticator(page);

  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole('heading', { name: 'Set up rePlan' })).toBeVisible();

  await page.getByLabel('Setup token').fill('wrong-token');
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await expect(page.getByRole('alert')).toContainText('setup token is not right');

  await page.getByLabel('Setup token').fill(E2E_SETUP_TOKEN.toLowerCase());
  await page.getByRole('button', { name: 'Create passkey' }).click();

  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  const codes = await page.getByTestId('recovery-code').allTextContents();
  expect(codes).toHaveLength(10);
  for (const code of codes) expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

  const proceed = page.getByRole('button', { name: 'Continue' });
  await expect(proceed).toBeDisabled();
  await page.getByLabel('I have saved these codes').check();
  await proceed.click();

  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.getByTestId('server-status')).toHaveText(/Server OK/);

  const [credential] = await getCredentials(authenticator);
  expect(credential?.isResidentCredential).toBe(true);

  fs.mkdirSync(path.dirname(AUTH_STATE_FILE), { recursive: true });
  fs.writeFileSync(CREDENTIAL_FILE, JSON.stringify(credential));
  fs.writeFileSync(CODES_FILE, JSON.stringify(codes));
  await page.context().storageState({ path: AUTH_STATE_FILE });

  // A second setup attempt is refused once a passkey exists.
  const again = await page.request.post('/api/auth/setup/options', {
    data: { token: E2E_SETUP_TOKEN },
  });
  expect(again.status()).toBe(409);
});
