import { useState } from 'react';

import {
  connectDrivePermanently,
  disconnectDrive,
  refreshDriveConnectionStatus,
  useDriveConnection,
} from '../api/google-drive/driveServerAuth';

/**
 * User-menu section: connect Google Drive once so the site gets Drive access
 * from the server, without the Google popup on every visit.
 */
export default function DriveConnection() {
  const connection = useDriveConnection();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message || 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = () => {
    if (
      window.confirm(
        'Disconnect Google Drive? The site will ask you to sign in to Google again when it needs Drive.'
      )
    ) {
      void run(disconnectDrive);
    }
  };

  return (
    <div className="rounded-lg border border-base-300 p-3 space-y-2 text-sm">
      <p className="font-medium">Google Drive</p>

      {(connection.status === 'unknown' || connection.status === 'loading') && (
        <p className="opacity-70">Checking…</p>
      )}

      {connection.status === 'error' && (
        <div className="space-y-1">
          <p className="text-error break-words">{connection.message}</p>
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => void refreshDriveConnectionStatus()}
          >
            Try again
          </button>
        </div>
      )}

      {connection.status === 'ready' && connection.connected && (
        <div className="space-y-1">
          <p className="text-success">
            Connected
            {connection.googleEmail ? ` as ${connection.googleEmail}` : ''}
          </p>
          <p className="opacity-70 text-xs">
            No Google sign-in needed to browse or upload photos.
          </p>
          <button
            type="button"
            className="btn btn-xs btn-ghost text-error"
            onClick={handleDisconnect}
            disabled={busy}
          >
            Disconnect
          </button>
        </div>
      )}

      {connection.status === 'ready' && !connection.connected && (
        <div className="space-y-1">
          <p className="opacity-70 text-xs">
            Connect once to stop signing in to Google every time you browse or
            upload photos.
          </p>
          <button
            type="button"
            className="btn btn-sm btn-outline btn-primary w-full"
            onClick={() => void run(connectDrivePermanently)}
            disabled={busy}
          >
            {busy ? 'Opening Google…' : 'Connect Google Drive'}
          </button>
        </div>
      )}

      {error && <p className="text-error break-words">{error}</p>}
    </div>
  );
}
