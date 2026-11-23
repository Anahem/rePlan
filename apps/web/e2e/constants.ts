import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const E2E_PORT = 4173;
export const E2E_ORIGIN = `http://localhost:${E2E_PORT}`;
/** Fixed first-run token (SETUP_TOKEN is honoured outside production only). */
export const E2E_SETUP_TOKEN = 'E2E0-TEST-SETP-T0KN';

const AUTH_DIR = fileURLToPath(new URL('./.auth/', import.meta.url));
export const AUTH_STATE_FILE = path.join(AUTH_DIR, 'state.json');
export const CREDENTIAL_FILE = path.join(AUTH_DIR, 'credential.json');
export const CODES_FILE = path.join(AUTH_DIR, 'codes.json');
