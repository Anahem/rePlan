import fs from 'node:fs';
import type { CDPSession, Page } from '@playwright/test';
import { CREDENTIAL_FILE } from './constants';

/** A Chromium virtual authenticator standing in for Face ID (platform, user-verifying). */
export interface VirtualAuthenticator {
  cdp: CDPSession;
  authenticatorId: string;
}

export interface SavedCredential {
  credentialId: string;
  isResidentCredential: boolean;
  rpId?: string;
  privateKey: string;
  userHandle?: string;
  signCount: number;
}

export async function addVirtualAuthenticator(page: Page): Promise<VirtualAuthenticator> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, authenticatorId };
}

export async function getCredentials(a: VirtualAuthenticator): Promise<SavedCredential[]> {
  const { credentials } = await a.cdp.send('WebAuthn.getCredentials', {
    authenticatorId: a.authenticatorId,
  });
  return credentials as SavedCredential[];
}

let bump = 0;

/**
 * Puts the passkey registered during setup on this page's authenticator. The
 * sign counter starts above anything the server has stored, so reusing the
 * passkey across tests never looks like a cloned authenticator.
 */
export async function addSavedPasskey(page: Page): Promise<VirtualAuthenticator> {
  const a = await addVirtualAuthenticator(page);
  const saved = JSON.parse(fs.readFileSync(CREDENTIAL_FILE, 'utf8')) as SavedCredential;
  const secondsSince2026 = Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 1000);
  bump = (bump + 1) % 10;
  await a.cdp.send('WebAuthn.addCredential', {
    authenticatorId: a.authenticatorId,
    credential: { ...saved, signCount: secondsSince2026 * 10 + bump },
  });
  return a;
}
