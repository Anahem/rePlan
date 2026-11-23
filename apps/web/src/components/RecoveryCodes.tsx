import { useState } from 'react';
import { Button } from './ui';

interface Props {
  codes: string[];
  onDone: () => void;
}

/** Shows freshly made recovery codes once, with copy and an "I've saved them" check. */
export function RecoveryCodes({ codes, onDone }: Props) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Each code signs you in once if you lose your passkey. They are shown only now. Save them in
        your password manager or somewhere safe offline.
      </p>
      <ol
        aria-label="Recovery codes"
        className="mt-4 grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-4 font-mono text-base tracking-wide dark:bg-slate-900"
      >
        {codes.map((code) => (
          <li key={code} data-testid="recovery-code" className="select-all text-center">
            {code}
          </li>
        ))}
      </ol>
      <Button variant="secondary" className="mt-3" onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy all codes'}
      </Button>
      <label className="mt-5 flex min-h-12 items-center gap-3 text-sm">
        <input
          type="checkbox"
          className="h-5 w-5"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
        />
        I have saved these codes
      </label>
      <Button className="mt-3" disabled={!saved} onClick={onDone}>
        Continue
      </Button>
    </div>
  );
}
