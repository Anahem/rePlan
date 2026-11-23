import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { AuthFrame, Button, ErrorText, inputClass } from '../../components/ui';
import {
  AUTH_STATE_KEY,
  authErrorMessage,
  fetchLoginOptions,
  signInWithPasskey,
  signInWithRecoveryCode,
} from '../../lib/auth';

/** Passkey sign-in, with a recovery-code fallback (SPEC §10). */
export function SignIn() {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'passkey' | 'recovery'>('passkey');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Challenges are single-use and live 5 minutes: fetch one ahead, refresh after use.
  const options = useQuery({
    queryKey: ['auth', 'login-options'],
    queryFn: fetchLoginOptions,
    staleTime: 4 * 60 * 1000,
    refetchInterval: 4 * 60 * 1000,
    retry: false,
  });

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY });
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
      void options.refetch();
    }
  };

  const passkey = () => signInWithPasskey(options.data);

  if (mode === 'recovery') {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      void run(() => signInWithRecoveryCode(code));
    };
    return (
      <AuthFrame title="Use a recovery code">
        <form onSubmit={submit}>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Each code works once. You will then add a new passkey.
          </p>
          <label className="mt-5 block text-sm font-medium">
            Recovery code
            <input
              className={`${inputClass} font-mono uppercase`}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="XXXX-XXXX-XXXX"
              required
            />
          </label>
          <Button type="submit" className="mt-5" disabled={busy || code.trim() === ''}>
            Sign in
          </Button>
          <ErrorText>{error}</ErrorText>
          <div className="mt-6 text-center">
            <Button variant="link" onClick={() => setMode('passkey')}>
              Back to passkey sign-in
            </Button>
          </div>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="rePlan">
      <Button disabled={busy} onClick={() => void run(passkey)}>
        {busy ? 'Waiting for passkey…' : 'Sign in with passkey'}
      </Button>
      <p className="mt-3 text-center text-xs text-slate-500 dark:text-slate-400">
        Face ID on iPhone. On a laptop, choose “use a phone” and scan the QR code.
      </p>
      <ErrorText>{error}</ErrorText>
      <div className="mt-8 text-center">
        <Button variant="link" onClick={() => setMode('recovery')}>
          Use a recovery code
        </Button>
      </div>
    </AuthFrame>
  );
}
