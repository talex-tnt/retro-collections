import { useCallback, useEffect, useState } from 'react';

import { api, itemLink, type Draft, type Status } from './api';
import { goTo } from './App';
import Chat from './Chat';
import DraftPanel from './DraftPanel';
import { useLiveDrafts } from './useLiveDrafts';

export default function DraftView({ draftId, status }: { draftId: string; status: Status | null }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'chat' | 'draft'>('chat');
  const [accepting, setAccepting] = useState(false);

  const load = useCallback(() => {
    api
      .draft(draftId)
      .then(setDraft)
      .catch((err: Error) => setError(err.message));
  }, [draftId]);
  useEffect(load, [load]);

  useLiveDrafts({
    onDraft: (updated) => {
      if (updated.id === draftId) setDraft(updated);
    },
    onDeleted: (id) => {
      if (id === draftId) goTo(null);
    },
  });

  const run = async (task: () => Promise<unknown>) => {
    setError(null);
    try {
      await task();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (!draft) {
    return (
      <div className="p-6 text-center">
        {error ? <div className="alert alert-error">{error}</div> : <span className="loading loading-spinner" />}
      </div>
    );
  }

  const locked = draft.status !== 'draft';
  const accept = () =>
    run(async () => {
      setAccepting(true);
      try {
        await api.accept(draft.id);
      } finally {
        setAccepting(false);
      }
    });
  const remove = () =>
    run(async () => {
      if (!window.confirm('Eliminare questa bozza e le sue foto dal Raspberry?')) return;
      await api.deleteDraft(draft.id);
      goTo(null);
    });

  const actions = (
    <div className="flex flex-wrap gap-2 items-center">
      {draft.status === 'accepted' ? (
        <>
          <span className="badge badge-success">Salvato nella collezione</span>
          <span className="text-xs opacity-60">Le foto sono su Drive; la bozza sparirà da qui fra qualche giorno.</span>
          {status && (
            <a className="btn btn-sm btn-primary" href={itemLink(status.siteUrl)}>
              Apri la collezione
            </a>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => goTo(null)}>
            Nuovo item
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn btn-sm btn-success"
          disabled={accepting || draft.busy || locked}
          onClick={accept}
        >
          {accepting || draft.status === 'accepting' ? (
            <>
              <span className="loading loading-spinner loading-xs" /> Salvo…
            </>
          ) : (
            '✓ Accetta e salva'
          )}
        </button>
      )}
      <button type="button" className="btn btn-sm btn-ghost text-error ml-auto" onClick={remove}>
        Elimina
      </button>
    </div>
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 max-w-7xl w-full mx-auto">
      <div role="tablist" className="tabs tabs-box m-2 lg:hidden">
        <button type="button" role="tab" className={`tab flex-1 ${tab === 'chat' ? 'tab-active' : ''}`} onClick={() => setTab('chat')}>
          Chat {draft.busy && <span className="loading loading-dots loading-xs ml-1" />}
        </button>
        <button type="button" role="tab" className={`tab flex-1 ${tab === 'draft' ? 'tab-active' : ''}`} onClick={() => setTab('draft')}>
          Bozza
        </button>
      </div>

      {error && <div className="alert alert-error text-sm mx-2 py-2">{error}</div>}
      {draft.accept.error && draft.status === 'draft' && (
        <div className="alert alert-error text-sm mx-2 py-2">
          Salvataggio non riuscito: {draft.accept.error}. Puoi riprovare: riprende da dove si era fermato.
        </div>
      )}

      <div className="flex-1 grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-3 p-2 min-h-0">
        <section className={`${tab === 'chat' ? 'flex' : 'hidden'} lg:flex flex-col min-h-[60dvh] lg:min-h-0`}>
          <Chat draft={draft} status={status} onError={setError} />
        </section>
        <section className={`${tab === 'draft' ? 'block' : 'hidden'} lg:block space-y-3`}>
          {actions}
          <DraftPanel draft={draft} locked={locked} onError={setError} />
        </section>
      </div>
    </div>
  );
}
