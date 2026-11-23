import type { AuthState } from '@replan/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const SIGNED_IN: AuthState = { setupRequired: false, signedIn: true, needsPasskey: false };

/** Stubs fetch: /api/auth/state returns `state`, /api/health is ok. */
function stubServer(state: AuthState) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/auth/state') return Response.json(state);
    if (url === '/api/today') {
      return Response.json({
        date: '2026-11-23',
        today: '2026-11-23',
        endingSoon: [],
        kinds: ['workout', 'skincare', 'diet'].map((kind) => ({
          kind,
          block: null,
          plan: null,
          logs: [],
          items: {},
          prefill: {},
          staples: [],
        })),
      });
    }
    if (url === '/api/health') {
      return Response.json({
        status: 'ok',
        db: 'ok',
        version: '0.0.0',
        time: new Date().toISOString(),
      });
    }
    return Response.json({ error: 'not_found' }, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('App shell', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('shows the five tabs and Today when signed in', async () => {
    const fetchMock = stubServer(SIGNED_IN);
    renderAt('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const labels = Array.from(nav.querySelectorAll('a')).map((a) => a.textContent);
    expect(labels).toEqual(['Today', 'Timeline', 'Blocks', 'Analysis', 'More']);
    expect(screen.getByRole('heading', { name: 'Today' })).toBeTruthy();
    expect(await screen.findAllByText('No active plan')).toHaveLength(3);
    // Every request carries the device time zone.
    const init = fetchMock.mock.calls[0]![1]!;
    expect(Object.keys(init.headers as Record<string, string>)).toContain('x-timezone');
  });

  it('renders placeholder pages for other tabs', async () => {
    stubServer(SIGNED_IN);
    renderAt('/blocks');
    expect(await screen.findByRole('heading', { name: 'Blocks' })).toBeTruthy();
  });

  it('links to Sign-in & devices from More', async () => {
    stubServer(SIGNED_IN);
    renderAt('/more');
    expect(await screen.findByRole('link', { name: /Sign-in & devices/ })).toBeTruthy();
  });
});

describe('auth gate', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('sends a fresh server to first-run setup', async () => {
    stubServer({ setupRequired: true, signedIn: false, needsPasskey: false });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Set up rePlan' })).toBeTruthy();
    expect(screen.getByLabelText('Setup token')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  });

  it('shows passkey sign-in when signed out', async () => {
    stubServer({ setupRequired: false, signedIn: false, needsPasskey: false });
    renderAt('/blocks');
    expect(await screen.findByRole('button', { name: 'Sign in with passkey' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use a recovery code' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  });

  it('forces a new passkey after a recovery-code sign-in', async () => {
    stubServer({ setupRequired: false, signedIn: true, needsPasskey: true });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Add a new passkey' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  });

  it('opens offline when this device was signed in before', async () => {
    localStorage.setItem('replan.signedIn', '1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    renderAt('/');
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeTruthy();
  });

  it('asks to reconnect when offline and never signed in', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    renderAt('/');
    expect(await screen.findByText(/Cannot reach the server/)).toBeTruthy();
  });
});
