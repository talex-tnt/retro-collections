import { useState } from 'react';

import { api } from './api';

/**
 * Starts Google's consent for Drive (same as the website's "Connect Google
 * Drive") and comes back to this page. Use the Google account whose Drive
 * holds the collection photos.
 */
export default function DriveReconnect({ className = 'btn btn-sm btn-warning' }: { className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      // Come back to this exact page (draft included) when Google is done.
      const { url } = await api.connectDrive(window.location.href);
      window.location.assign(url);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex flex-col gap-1">
      <button type="button" className={className} disabled={busy} onClick={start}>
        {busy ? <span className="loading loading-spinner loading-xs" /> : 'Reconnect Google Drive'}
      </button>
      {error && <span className="text-xs text-error">{error}</span>}
    </span>
  );
}
