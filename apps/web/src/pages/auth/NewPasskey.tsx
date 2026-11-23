import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AuthFrame, Button, ErrorText } from '../../components/ui';
import { AUTH_STATE_KEY, addPasskey, authErrorMessage, signOut } from '../../lib/auth';

/** After a recovery-code sign-in, a new passkey is required before anything else (SPEC §10). */
export function NewPasskey() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const add = async () => {
    setBusy(true);
    setError('');
    try {
      await addPasskey();
      await queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY });
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  };

  const cancel = async () => {
    await signOut().catch(() => undefined);
    await queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY });
  };

  return (
    <AuthFrame title="Add a new passkey">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        You signed in with a recovery code. Create a passkey on this device to continue.
      </p>
      <Button className="mt-5" disabled={busy} onClick={() => void add()}>
        {busy ? 'Waiting for passkey…' : 'Create passkey'}
      </Button>
      <ErrorText>{error}</ErrorText>
      <div className="mt-8 text-center">
        <Button variant="link" onClick={() => void cancel()}>
          Sign out
        </Button>
      </div>
    </AuthFrame>
  );
}
