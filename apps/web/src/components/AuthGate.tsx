import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { AUTH_STATE_KEY, fetchAuthState } from '../lib/auth';
import { NewPasskey } from '../pages/auth/NewPasskey';
import { Setup } from '../pages/auth/Setup';
import { SignIn } from '../pages/auth/SignIn';
import { AuthFrame, Button } from './ui';

/**
 * Decides what to show from the server's auth state: first-run setup, sign-in,
 * the forced new-passkey step after a recovery code, or the app.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const state = useQuery({
    queryKey: AUTH_STATE_KEY,
    queryFn: fetchAuthState,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  if (state.isPending) {
    return <div className="h-full" aria-busy="true" />;
  }
  if (state.isError) {
    return (
      <AuthFrame title="rePlan">
        <p className="text-center text-sm text-slate-600 dark:text-slate-300">
          Cannot reach the server. Connect to the internet and Tailscale, then try again.
        </p>
        <Button className="mt-5" onClick={() => void state.refetch()}>
          Try again
        </Button>
      </AuthFrame>
    );
  }

  const s = state.data;
  if (s.setupRequired) {
    return location.pathname === '/setup' ? <Setup /> : <Navigate to="/setup" replace />;
  }
  if (location.pathname === '/setup') return <Navigate to="/" replace />;
  if (!s.signedIn) return <SignIn />;
  if (s.needsPasskey) return <NewPasskey />;
  return <>{children}</>;
}
