import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Passkey, Session } from '@replan/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { RecoveryCodes } from '../components/RecoveryCodes';
import { Button, Card, ErrorText, formatDateTime } from '../components/ui';
import {
  AUTH_STATE_KEY,
  addPasskey,
  authErrorMessage,
  listPasskeys,
  listSessions,
  recoveryStatus,
  regenerateRecoveryCodes,
  removePasskey,
  renamePasskey,
  revokeSession,
  signOut,
} from '../lib/auth';

const METHOD_LABEL: Record<Session['method'], string> = {
  setup: 'first setup',
  passkey: 'passkey',
  recovery: 'recovery code',
};

/** Settings → Sign-in & devices (SPEC §6, §10). */
export function Devices() {
  const queryClient = useQueryClient();
  const passkeys = useQuery({ queryKey: ['auth', 'passkeys'], queryFn: listPasskeys });
  const sessions = useQuery({ queryKey: ['auth', 'sessions'], queryFn: listSessions });
  const recovery = useQuery({ queryKey: ['auth', 'recovery'], queryFn: recoveryStatus });
  const [error, setError] = useState('');
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['auth'] });
  const onError = (err: unknown) => setError(authErrorMessage(err));
  const onSuccess = () => {
    setError('');
    return refresh();
  };

  const add = useMutation({ mutationFn: () => addPasskey(), onSuccess, onError });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => renamePasskey(id, name),
    onSuccess,
    onError,
  });
  const remove = useMutation({ mutationFn: removePasskey, onSuccess, onError });
  const revoke = useMutation({ mutationFn: revokeSession, onSuccess, onError });
  const regenerate = useMutation({
    mutationFn: regenerateRecoveryCodes,
    onSuccess: (codes) => {
      setError('');
      setNewCodes(codes);
    },
    onError,
  });
  const logout = useMutation({
    mutationFn: signOut,
    onSettled: () => queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY }),
  });

  if (newCodes) {
    return (
      <section className="py-6">
        <h1 className="text-2xl font-semibold">New recovery codes</h1>
        <Card className="mt-6">
          <RecoveryCodes
            codes={newCodes}
            onDone={() => {
              setNewCodes(null);
              void refresh();
            }}
          />
        </Card>
      </section>
    );
  }

  const onRename = (p: Passkey) => {
    const name = window.prompt('Passkey name', p.name)?.trim();
    if (name && name !== p.name) rename.mutate({ id: p.id, name });
  };
  const onRemove = (p: Passkey) => {
    if (
      window.confirm(
        `Remove the passkey “${p.name}”? Devices already signed in stay signed in until you revoke them below.`,
      )
    ) {
      remove.mutate(p.id);
    }
  };
  const onRegenerate = () => {
    if (window.confirm('Make 10 new recovery codes? Your current codes stop working.')) {
      regenerate.mutate();
    }
  };

  return (
    <section className="py-6">
      <Link to="/more" className="text-sm text-sky-600 dark:text-sky-400">
        ‹ More
      </Link>
      <h1 className="mt-1 text-2xl font-semibold">Sign-in &amp; devices</h1>
      <ErrorText>{error}</ErrorText>

      <h2 className="mt-6 text-sm font-semibold tracking-wide text-slate-500 uppercase">
        Passkeys
      </h2>
      <Card className="mt-2">
        <ul aria-label="Passkeys" className="divide-y divide-slate-200 dark:divide-slate-700">
          {passkeys.data?.map((p) => (
            <li key={p.id} className="py-3 first:pt-0">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{p.name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Added {formatDateTime(p.createdAt)}
                    {p.lastUsedAt ? ` · last used ${formatDateTime(p.lastUsedAt)}` : ''}
                    {p.synced ? ' · synced' : ''}
                  </p>
                </div>
                <div className="flex shrink-0">
                  <Button variant="link" onClick={() => onRename(p)}>
                    Rename
                  </Button>
                  <Button
                    variant="danger"
                    aria-label={`Remove ${p.name}`}
                    onClick={() => onRemove(p)}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
        <Button
          variant="secondary"
          className="mt-3"
          disabled={add.isPending}
          onClick={() => add.mutate()}
        >
          {add.isPending ? 'Waiting for passkey…' : 'Add a passkey'}
        </Button>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          Adds a passkey on this device, or on a phone via the QR code.
        </p>
      </Card>

      <h2 className="mt-6 text-sm font-semibold tracking-wide text-slate-500 uppercase">
        Signed-in sessions
      </h2>
      <Card className="mt-2">
        <ul aria-label="Sessions" className="divide-y divide-slate-200 dark:divide-slate-700">
          {sessions.data?.map((s) => (
            <li key={s.id} className="flex items-start justify-between gap-2 py-3 first:pt-0">
              <div>
                <p className="font-medium">
                  {s.device}
                  {s.current && (
                    <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-xs text-sky-700 dark:bg-sky-900 dark:text-sky-200">
                      This device
                    </span>
                  )}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Signed in {formatDateTime(s.createdAt)} with {METHOD_LABEL[s.method]} · active{' '}
                  {formatDateTime(s.lastSeenAt)}
                </p>
              </div>
              {!s.current && (
                <Button
                  variant="danger"
                  aria-label={`Revoke ${s.device}`}
                  onClick={() => revoke.mutate(s.id)}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <h2 className="mt-6 text-sm font-semibold tracking-wide text-slate-500 uppercase">
        Recovery codes
      </h2>
      <Card className="mt-2">
        {recovery.data && (
          <p data-testid="recovery-status" className="text-sm">
            {recovery.data.remaining} of {recovery.data.total} unused
          </p>
        )}
        <Button
          variant="secondary"
          className="mt-3"
          disabled={regenerate.isPending}
          onClick={onRegenerate}
        >
          Make new recovery codes
        </Button>
      </Card>

      <Button
        variant="secondary"
        className="mt-8"
        disabled={logout.isPending}
        onClick={() => logout.mutate()}
      >
        Sign out
      </Button>
    </section>
  );
}
