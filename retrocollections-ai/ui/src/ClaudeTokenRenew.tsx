import { useState } from 'react';

import { api } from './api';

/**
 * Renews the yearly Claude token from the page: the server runs
 * `claude setup-token`, we show its sign-in link, the owner pastes the code.
 */
export default function ClaudeTokenRenew({ onDone }: { onDone?: () => void }) {
  const [step, setStep] = useState<'idle' | 'starting' | 'code' | 'saving' | 'done'>('idle');
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setError(null);
    setStep('starting');
    try {
      const result = await api.startClaudeRenewal();
      setUrl(result.url);
      setStep('code');
      window.open(result.url, '_blank', 'noopener');
    } catch (err) {
      setError((err as Error).message);
      setStep('idle');
    }
  };

  const finish = async () => {
    setError(null);
    setStep('saving');
    try {
      await api.finishClaudeRenewal(code);
      setCode('');
      setStep('done');
      onDone?.();
    } catch (err) {
      // The server ends the sign-in on failure: start again with a new link.
      setError(`${(err as Error).message} Press the button to try again.`);
      setCode('');
      setStep('idle');
    }
  };

  const cancel = () => {
    void api.cancelClaudeRenewal().catch(() => undefined);
    setStep('idle');
    setCode('');
  };

  if (step === 'done') return <span className="badge badge-success">New Claude token saved</span>;

  if (step === 'idle' || step === 'starting') {
    return (
      <div className="space-y-1">
        <button type="button" className="btn btn-sm btn-primary" disabled={step === 'starting'} onClick={start}>
          {step === 'starting' && <span className="loading loading-spinner loading-xs" />}
          Renew Claude token
        </button>
        {error && <div className="text-xs text-error">{error}</div>}
      </div>
    );
  }

  return (
    <div className="space-y-2 w-full text-sm">
      <p>
        1.{' '}
        <a className="link link-primary" href={url} target="_blank" rel="noopener noreferrer">
          Open the Claude sign-in page
        </a>{' '}
        and sign in with your Claude account.
      </p>
      <p>2. Paste the code it shows here:</p>
      <div className="flex gap-2">
        <input
          className="input input-sm flex-1 min-w-0"
          value={code}
          autoComplete="off"
          spellCheck={false}
          placeholder="Code from claude.ai"
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && code.trim() && void finish()}
        />
        <button type="button" className="btn btn-sm btn-primary" disabled={!code.trim() || step === 'saving'} onClick={finish}>
          {step === 'saving' && <span className="loading loading-spinner loading-xs" />}
          Save
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={cancel}>
          Cancel
        </button>
      </div>
      {error && <div className="text-xs text-error">{error}</div>}
    </div>
  );
}
