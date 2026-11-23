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

describe('App shell', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the five tabs and the Today placeholder', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ status: 'ok', db: 'ok', version: '0.0.0', time: new Date().toISOString() }),
      ),
    );
    renderAt('/');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const labels = Array.from(nav.querySelectorAll('a')).map((a) => a.textContent);
    expect(labels).toEqual(['Today', 'Timeline', 'Blocks', 'Analysis', 'More']);
    expect(screen.getByRole('heading', { name: 'Today' })).toBeTruthy();
    expect(await screen.findByText('Server OK · v0.0.0')).toBeTruthy();
  });

  it('renders placeholder pages for other tabs', () => {
    vi.stubGlobal('fetch', vi.fn());
    renderAt('/blocks');
    expect(screen.getByRole('heading', { name: 'Blocks' })).toBeTruthy();
  });
});
