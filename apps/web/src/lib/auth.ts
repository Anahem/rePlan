import {
  authStateSchema,
  passkeySchema,
  recoveryCodesResponseSchema,
  recoveryStatusSchema,
  sessionSchema,
  type AuthState,
  type Passkey,
  type RecoveryStatus,
  type Session,
} from '@replan/shared';
import {
  WebAuthnError,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { z } from 'zod';
import { ApiError, api } from './api';

export const AUTH_STATE_KEY = ['auth', 'state'] as const;

/** Remembers that this device was signed in, so the app opens offline (DECISIONS.md #20). */
const SIGNED_IN_FLAG = 'replan.signedIn';

function rememberSignedIn(signedIn: boolean) {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_FLAG, '1');
    else localStorage.removeItem(SIGNED_IN_FLAG);
  } catch {
    // storage unavailable (private mode): the app just needs the network to open
  }
}

function wasSignedIn(): boolean {
  try {
    return localStorage.getItem(SIGNED_IN_FLAG) === '1';
  } catch {
    return false;
  }
}

export interface ClientAuthState extends AuthState {
  /** True when the server couldn't be reached and the last known state is used. */
  offline: boolean;
}

export async function fetchAuthState(): Promise<ClientAuthState> {
  try {
    const state = authStateSchema.parse(await api('/api/auth/state'));
    rememberSignedIn(state.signedIn && !state.needsPasskey);
    return { ...state, offline: false };
  } catch (err) {
    // Offline (fetch threw, or the service worker had nothing): trust the last state.
    if (!(err instanceof ApiError) && wasSignedIn()) {
      return { setupRequired: false, signedIn: true, needsPasskey: false, offline: true };
    }
    throw err;
  }
}

export function forgetSignedIn() {
  rememberSignedIn(false);
}

/** A readable message for a failed passkey or auth call. */
export function authErrorMessage(err: unknown): string {
  if (err instanceof WebAuthnError || (err instanceof Error && err.name === 'NotAllowedError')) {
    return 'Passkey request was cancelled or timed out. Try again.';
  }
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'bad_token':
        return 'That setup token is not right. Check the server log and try again.';
      case 'bad_code':
        return 'That recovery code is not valid or was already used.';
      case 'unknown_credential':
        return 'This passkey is not registered here. Use another one or a recovery code.';
      case 'verification_failed':
        return 'The passkey could not be verified. Try again.';
      case 'last_passkey':
        return 'You cannot remove your only passkey. Add another one first.';
      case 'setup_done':
        return 'Setup is already complete. Sign in instead.';
      case 'http_error':
        return err.status === 429
          ? 'Too many attempts. Wait a minute and try again.'
          : 'Something went wrong.';
    }
    if (err.status === 429) return 'Too many attempts. Wait a minute and try again.';
  }
  if (err instanceof TypeError) return 'Cannot reach the server. Check your connection.';
  return 'Something went wrong. Try again.';
}

// ---- flows ------------------------------------------------------------------

export async function runSetup(token: string, name?: string): Promise<string[]> {
  const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>('/api/auth/setup/options', {
    body: { token },
  });
  const response = await startRegistration({ optionsJSON });
  const res = await api('/api/auth/setup/verify', { body: { token, response, name } });
  rememberSignedIn(true);
  return recoveryCodesResponseSchema.parse(res).recoveryCodes;
}

export const fetchLoginOptions = () =>
  api<PublicKeyCredentialRequestOptionsJSON>('/api/auth/login/options', { method: 'POST' });

/**
 * Passkey sign-in. Pass options fetched in advance so the Face ID prompt opens
 * straight from the tap (Safari wants WebAuthn calls close to a user gesture).
 */
export async function signInWithPasskey(
  prefetched?: PublicKeyCredentialRequestOptionsJSON,
): Promise<void> {
  const optionsJSON = prefetched ?? (await fetchLoginOptions());
  const response = await startAuthentication({ optionsJSON });
  await api('/api/auth/login/verify', { body: { response } });
  rememberSignedIn(true);
}

export async function signInWithRecoveryCode(code: string): Promise<number> {
  const res = await api<{ remaining: number }>('/api/auth/recovery', { body: { code } });
  return res.remaining;
}

export async function addPasskey(name?: string): Promise<Passkey> {
  const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>(
    '/api/auth/passkeys/options',
    { method: 'POST' },
  );
  const response = await startRegistration({ optionsJSON });
  const res = await api('/api/auth/passkeys/verify', { body: { response, name } });
  rememberSignedIn(true);
  return passkeySchema.parse(res);
}

export async function signOut(): Promise<void> {
  await api('/api/auth/logout', { method: 'POST' });
  forgetSignedIn();
}

export const listPasskeys = async (): Promise<Passkey[]> =>
  z.array(passkeySchema).parse(await api('/api/auth/passkeys'));

export const renamePasskey = async (id: string, name: string): Promise<Passkey> =>
  passkeySchema.parse(await api(`/api/auth/passkeys/${id}`, { method: 'PATCH', body: { name } }));

export const removePasskey = (id: string) => api(`/api/auth/passkeys/${id}`, { method: 'DELETE' });

export const listSessions = async (): Promise<Session[]> =>
  z.array(sessionSchema).parse(await api('/api/auth/sessions'));

export const revokeSession = (id: string) => api(`/api/auth/sessions/${id}`, { method: 'DELETE' });

export const recoveryStatus = async (): Promise<RecoveryStatus> =>
  recoveryStatusSchema.parse(await api('/api/auth/recovery-codes'));

export const regenerateRecoveryCodes = async (): Promise<string[]> =>
  recoveryCodesResponseSchema.parse(await api('/api/auth/recovery-codes', { method: 'POST' }))
    .recoveryCodes;
