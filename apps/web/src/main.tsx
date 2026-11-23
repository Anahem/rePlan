import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { ApiError } from './lib/api';
import { AUTH_STATE_KEY } from './lib/auth';
import './index.css';

// Any 401/403 from the API (session expired or revoked) re-checks the auth state,
// which shows the sign-in screen when needed.
const onError = (err: unknown) => {
  if (err instanceof ApiError && (err.status === 401 || err.code === 'passkey_required')) {
    void queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY });
  }
};
const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
