import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { RecoveryCodes } from '../../components/RecoveryCodes';
import { AuthFrame, Button, ErrorText, inputClass } from '../../components/ui';
import { AUTH_STATE_KEY, authErrorMessage, runSetup } from '../../lib/auth';

/** First run (SPEC §10): setup token, first passkey, then 10 recovery codes shown once. */
export function Setup() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setCodes(await runSetup(token.trim()));
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (codes) {
    return (
      <AuthFrame title="Save your recovery codes">
        <RecoveryCodes
          codes={codes}
          onDone={() => {
            // Only now let the app see the signed-in state, so the codes stay on screen.
            void queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY });
            void navigate('/', { replace: true });
          }}
        />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Set up rePlan">
      <form onSubmit={(e) => void submit(e)}>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Enter the one-time setup token from the server log, then create a passkey with Face ID.
        </p>
        <label className="mt-5 block text-sm font-medium">
          Setup token
          <input
            className={`${inputClass} font-mono uppercase`}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            required
          />
        </label>
        <Button type="submit" className="mt-5" disabled={busy || token.trim() === ''}>
          {busy ? 'Waiting for passkey…' : 'Create passkey'}
        </Button>
        <ErrorText>{error}</ErrorText>
      </form>
    </AuthFrame>
  );
}
