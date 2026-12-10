import { useCallback, useEffect, useRef, useState } from 'react';

import { api, hasUnsavedChanges, siteItemLink, type Draft, type Status } from './api';
import { goTo } from './App';
import Chat from './Chat';
import DraftPanel from './DraftPanel';
import DriveReconnect from './DriveReconnect';
import { jobsOf, removeDraftJobs } from './uploadQueue';
import { useLiveDrafts } from './useLiveDrafts';
import { useUploads } from './useUploads';

export default function DraftView({ draftId, status }: { draftId: string; status: Status | null }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'chat' | 'draft'>('chat');
  const [accepting, setAccepting] = useState(false);
  const uploads = useUploads(draftId);
  const pendingUploads = uploads.filter((job) => job.status !== 'failed').length;
  const failedUploads = uploads.length - pendingUploads;

  const load = useCallback(() => {
    api
      .draft(draftId)
      .then(setDraft)
      .catch((err: Error) => setError(err.message));
  }, [draftId]);
  useEffect(load, [load]);

  // "Start without photos" creates the draft at once: if it's left without
  // photos, messages or a title, don't keep it around.
  const latest = useRef<Draft | null>(null);
  latest.current = draft;
  useEffect(
    () => () => {
      const current = latest.current;
      const empty =
        current &&
        current.status === 'draft' &&
        !current.busy &&
        current.photos.length === 0 &&
        current.messages.length === 0 &&
        !current.title.trim() &&
        !current.description.trim() &&
        current.tags.length === 0 &&
        jobsOf(current.id).length === 0;
      if (empty) void api.deleteDraft(current.id).catch(() => undefined);
    },
    [draftId],
  );

  // Belt and braces: while the assistant works, also check every few seconds.
  const busy = Boolean(draft?.busy || draft?.status === 'accepting');
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => document.visibilityState === 'visible' && load(), 5000);
    return () => window.clearInterval(timer);
  }, [busy, load]);

  useLiveDrafts({
    onResync: load,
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
  const unsaved = hasUnsavedChanges(draft);
  const saveItemChanges = () =>
    run(async () => {
      setAccepting(true);
      try {
        await api.saveChanges(draft.id);
      } finally {
        setAccepting(false);
      }
    });
  const undoChanges = () =>
    run(async () => {
      if (draft.saved) await api.updateDraft(draft.id, draft.saved);
    });
  const accept = () =>
    run(async () => {
      if (
        failedUploads > 0 &&
        !window.confirm(`${failedUploads} photo(s) failed to upload and will not be saved. Continue?`)
      ) {
        return;
      }
      setAccepting(true);
      try {
        await api.accept(draft.id);
      } finally {
        setAccepting(false);
      }
    });
  const remove = () =>
    run(async () => {
      if (!window.confirm('Delete this draft and its photos from the Raspberry Pi?')) return;
      removeDraftJobs(draft.id);
      await api.deleteDraft(draft.id);
      goTo(null);
    });

  const actions = (
    <div className="flex flex-wrap gap-2 items-center">
      {draft.status === 'accepted' ? (
        <>
          {unsaved ? (
            <>
              <button
                type="button"
                className="btn btn-sm btn-success"
                disabled={accepting || draft.busy}
                onClick={saveItemChanges}
              >
                {accepting ? <span className="loading loading-spinner loading-xs" /> : '✓'} Save changes
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={accepting || draft.busy}
                onClick={undoChanges}
              >
                Undo changes
              </button>
            </>
          ) : (
            <span className="badge badge-success">Saved to the collection</span>
          )}
          {status && (
            <a
              className="btn btn-sm btn-primary"
              href={siteItemLink(status.siteUrl, draft.accept.itemPath)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open on Retro Collections ↗
            </a>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => goTo(null)}>
            New item
          </button>
          <span className="text-xs opacity-60 basis-full">
            {unsaved
              ? 'Title, description or tags differ from the saved item: press "Save changes" to update it.'
              : 'Found a mistake? Ask in the chat or edit title, description and tags here, then "Save changes". This draft is removed from here a few days after the last change.'}
          </span>
        </>
      ) : (
        <button
          type="button"
          className="btn btn-sm btn-success"
          disabled={accepting || draft.busy || locked || pendingUploads > 0}
          title={pendingUploads > 0 ? 'Wait for the photos to finish uploading' : undefined}
          onClick={accept}
        >
          {accepting || draft.status === 'accepting' ? (
            <>
              <span className="loading loading-spinner loading-xs" /> Saving…
            </>
          ) : pendingUploads > 0 ? (
            `Uploading ${pendingUploads} photo(s)…`
          ) : (
            '✓ Accept and save'
          )}
        </button>
      )}
      <button type="button" className="btn btn-sm btn-ghost text-error ml-auto" onClick={remove}>
        Delete
      </button>
    </div>
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 max-w-7xl w-full mx-auto">
      <div role="tablist" className="tabs tabs-box m-2 lg:hidden">
        <button
          type="button"
          role="tab"
          className={`tab flex-1 ${tab === 'chat' ? 'tab-active' : ''}`}
          onClick={() => setTab('chat')}
        >
          Chat {draft.busy && <span className="loading loading-dots loading-xs ml-1" />}
        </button>
        <button
          type="button"
          role="tab"
          className={`tab flex-1 ${tab === 'draft' ? 'tab-active' : ''}`}
          onClick={() => setTab('draft')}
        >
          Draft
          {uploads.length > 0 && (
            <span className={`badge badge-xs ml-1 ${failedUploads ? 'badge-error' : 'badge-info'}`}>
              {uploads.length}
            </span>
          )}
        </button>
      </div>

      {error && <div className="alert alert-error text-sm mx-2 py-2">{error}</div>}
      {draft.itemMissing && (
        <div className="alert alert-warning text-sm mx-2 py-2">
          This item is no longer in the collection (deleted on the website?): changes can't be saved.
        </div>
      )}
      {draft.accept.error && draft.status === 'draft' && (
        <div className="alert alert-error text-sm mx-2 py-2">
          <span className="flex-1">
            Saving failed: {draft.accept.error}. You can try again: it continues where it stopped.
          </span>
          {/drive/i.test(draft.accept.error) && /connect|revoked/i.test(draft.accept.error) && <DriveReconnect />}
        </div>
      )}

      <div className="flex-1 grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-3 p-2 min-h-0">
        <section className={`${tab === 'chat' ? 'flex' : 'hidden'} lg:flex flex-col min-h-[60dvh] lg:min-h-0`}>
          <Chat draft={draft} status={status} pendingUploads={pendingUploads} onError={setError} />
        </section>
        <section className={`${tab === 'draft' ? 'block' : 'hidden'} lg:block space-y-3`}>
          {actions}
          <DraftPanel draft={draft} locked={locked} onError={setError} />
        </section>
      </div>
    </div>
  );
}
