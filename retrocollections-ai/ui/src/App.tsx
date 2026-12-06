import { useEffect, useState } from 'react';

import { api, type Status } from './api';
import DraftList from './DraftList';
import DriveReconnect from './DriveReconnect';
import DraftView from './DraftView';

const readRoute = () => {
  const match = window.location.hash.match(/^#\/d\/([\w-]+)/);
  return match ? match[1] : null;
};

export const goTo = (draftId: string | null) => {
  window.location.hash = draftId ? `/d/${draftId}` : '/';
};

export default function App() {
  const [draftId, setDraftId] = useState(readRoute);
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  useEffect(() => {
    const onHash = () => setDraftId(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Back from Google's consent screen: ?driveAuth=connected|error.
  const [driveNotice] = useState(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('driveAuth');
    if (!result) return null;
    const reason = url.searchParams.get('driveAuthError');
    url.searchParams.delete('driveAuth');
    url.searchParams.delete('driveAuthError');
    window.history.replaceState(null, '', url.toString());
    return result === 'connected'
      ? { ok: true, text: 'Google Drive connected.' }
      : { ok: false, text: `Google Drive was not connected${reason ? ` (${reason})` : ''}. Try again.` };
  });
  const [showNotice, setShowNotice] = useState(Boolean(driveNotice));

  useEffect(() => {
    const load = () =>
      api
        .status()
        .then((value) => {
          setStatus(value);
          setStatusError(null);
        })
        .catch((error: Error) => setStatusError(error.message));
    void load();
    // Refresh when coming back to the tab, e.g. after reconnecting Drive.
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void load(), 2 * 60 * 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, []);
  const driveBroken = Boolean(status && (status.driveError || (status.drive && !status.drive.connected)));

  const problems = [
    ...(status?.missingSetup.map((item) => `Missing setup: ${item}`) ?? []),
    ...(status?.userError ? [`Firebase sign-in failed: ${status.userError}`] : []),
    ...(statusError ? [`The server is not responding: ${statusError}`] : []),
    ...(status?.storage && status.storage.usedMb > status.storage.maxMb * 0.9
      ? [`Almost out of space: ${status.storage.usedMb} MB of ${status.storage.maxMb} MB used. Save or delete some drafts.`]
      : []),
  ];

  return (
    <div className="min-h-dvh bg-base-200 text-base-content flex flex-col">
      <header className="navbar bg-base-100 border-b border-base-300 px-3 gap-2 sticky top-0 z-20">
        <div className="flex-1 flex items-center gap-2 min-w-0">
          <button type="button" className="btn btn-ghost btn-sm px-2 text-primary font-bold" onClick={() => goTo(null)}>
            ✨ Retro Collections AI
          </button>
          {status?.env === 'dev' && <span className="badge badge-warning badge-sm">dev</span>}
        </div>
        {status && (
          <a className="btn btn-ghost btn-sm" href={status.siteUrl}>
            ← Collection
          </a>
        )}
      </header>

      {showNotice && driveNotice && (
        <div className="px-3 pt-3">
          <div role="status" className={`alert ${driveNotice.ok ? 'alert-success' : 'alert-error'} text-sm py-2`}>
            <span className="flex-1">{driveNotice.text}</span>
            <button type="button" className="btn btn-xs btn-ghost" onClick={() => setShowNotice(false)}>
              ✕
            </button>
          </div>
        </div>
      )}

      {driveBroken && (
        <div className="px-3 pt-3">
          <div role="alert" className="alert alert-warning text-sm py-2 flex flex-wrap">
            <span className="flex-1 min-w-48">
              Google Drive is not connected or Google revoked the access
              {status?.driveError ? ` (${status.driveError})` : ''}. Reconnect it with the Google account that holds
              the collection photos{status?.user?.email ? ` (usually ${status.user.email})` : ''}.
            </span>
            <DriveReconnect />
          </div>
        </div>
      )}

      {status?.claudeToken && status.claudeToken.daysLeft < 30 && (
        <div className="px-3 pt-3">
          <div role="alert" className={`alert ${status.claudeToken.daysLeft < 0 ? 'alert-error' : 'alert-warning'} text-sm py-2 block`}>
            <p>
              {status.claudeToken.daysLeft < 0
                ? 'The Claude token has expired: the assistant cannot answer until you renew it.'
                : `The Claude token expires in ${status.claudeToken.daysLeft} day(s) (${status.claudeToken.expiresAt.slice(0, 10)}).`}{' '}
              Renew it with one command, on the Raspberry Pi:
            </p>
            <code className="block my-1 select-all break-all">~/docker/retrocollections-ai/renew-claude-token.sh</code>
            <p className="opacity-80">
              or from the Mac: <code className="select-all">retrocollections-ai/scripts/deploy.sh --renew-claude-token</code>.
              Open the link it prints, sign in to Claude, paste the code back: it saves the token and restarts.
            </p>
          </div>
        </div>
      )}

      {problems.length > 0 && (
        <div className="p-3 space-y-2">
          {problems.map((problem) => (
            <div key={problem} role="alert" className="alert alert-warning text-sm py-2">
              {problem}
            </div>
          ))}
        </div>
      )}

      <main className="flex-1 flex flex-col min-h-0">
        {draftId ? <DraftView draftId={draftId} status={status} /> : <DraftList status={status} />}
      </main>

      <footer className="text-[11px] opacity-50 text-center py-2">
        retrocollections-ai {status?.version ?? ''} · {status?.commit?.slice(0, 7) ?? ''}
        {status?.user?.email ? ` · ${status.user.email}` : ''}
        {status?.storage ? ` · ${status.storage.usedMb}/${status.storage.maxMb} MB` : ''}
      </footer>
    </div>
  );
}
