import { useEffect, useState } from 'react';

import { api, type Status } from './api';
import DraftList from './DraftList';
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

  useEffect(() => {
    api
      .status()
      .then(setStatus)
      .catch((error: Error) => setStatusError(error.message));
  }, []);

  const problems = [
    ...(status?.missingSetup.map((item) => `Configurazione mancante: ${item}`) ?? []),
    ...(status?.userError ? [`Accesso a Firebase non riuscito: ${status.userError}`] : []),
    ...(status?.driveError ? [`Drive: ${status.driveError}`] : []),
    ...(status?.drive && !status.drive.connected
      ? ['Google Drive non è collegato: sul sito apri il menu utente → "Connect Google Drive".']
      : []),
    ...(statusError ? [`Il server non risponde: ${statusError}`] : []),
    ...(status?.storage && status.storage.usedMb > status.storage.maxMb * 0.9
      ? [`Spazio quasi esaurito: ${status.storage.usedMb} MB su ${status.storage.maxMb} MB. Salva o elimina qualche bozza.`]
      : []),
  ];

  return (
    <div className="min-h-dvh bg-base-200 text-base-content flex flex-col">
      <header className="navbar bg-base-100 border-b border-base-300 px-3 gap-2 sticky top-0 z-20">
        <div className="flex-1 flex items-center gap-2 min-w-0">
          <button type="button" className="btn btn-ghost btn-sm px-2 text-primary font-bold" onClick={() => goTo(null)}>
            ✨ Retro AI
          </button>
          {status?.env === 'dev' && <span className="badge badge-warning badge-sm">dev</span>}
        </div>
        {status && (
          <a className="btn btn-ghost btn-sm" href={status.siteUrl}>
            ← Collezione
          </a>
        )}
      </header>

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
