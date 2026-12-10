import { useCallback, useEffect, useState } from 'react';

import { api, driveThumbUrl, type DraftSummary, type ItemSummary, type Status } from './api';
import { goTo } from './App';
import { enqueue, removeDraftJobs } from './uploadQueue';
import { useLiveDrafts } from './useLiveDrafts';

const STATUS_LABEL: Record<DraftSummary['status'], string> = {
  draft: 'Draft',
  accepting: 'Saving…',
  accepted: 'Saved',
};

/** Finds an item already in the collection and opens it in the chat to fix it. */
function FixItem({ model }: { model: string }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<ItemSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setItems(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setLoading(true);
      api
        .items(q)
        .then((found) => {
          setItems(found);
          setError(null);
        })
        .catch((err: Error) => setError(err.message))
        .finally(() => setLoading(false));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  const open = async (item: ItemSummary) => {
    setError(null);
    try {
      const draft = await api.draftFromItem(item.path, model || undefined);
      goTo(draft.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="card bg-base-100 border border-base-300 shadow-sm">
      <div className="card-body p-4 gap-3">
        <h2 className="card-title text-base">Fix a saved item</h2>
        <p className="text-xs opacity-70">
          Find an item of the collection and ask the assistant to fix its title, description or tags.
        </p>
        <input
          className="input input-bordered w-full text-base sm:text-sm"
          placeholder="Search by name or tag"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {loading && <span className="loading loading-spinner loading-sm" />}
        {error && <div className="alert alert-error text-sm py-2">{error}</div>}
        {items && items.length === 0 && !loading && <p className="text-xs opacity-60">No items found.</p>}
        {items && items.length > 0 && (
          <ul className="divide-y divide-base-300">
            {items.map((item) => (
              <li key={item.path}>
                <button
                  type="button"
                  className="w-full flex items-center gap-3 text-left py-2 hover:bg-base-200 rounded px-1"
                  onClick={() => open(item)}
                >
                  {item.previewId ? (
                    <img
                      src={driveThumbUrl(item.previewId)}
                      alt=""
                      loading="lazy"
                      className="h-14 w-14 object-cover rounded-lg shrink-0 bg-base-300"
                    />
                  ) : (
                    <div className="h-14 w-14 rounded-lg bg-base-300 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium text-sm">{item.name}</div>
                    <div className="text-xs opacity-60">
                      {item.collectionName ?? ''}
                      {item.tags.length ? ` · ${item.tags.join(', ')}` : ''}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Starts a new item from photos, and lists the drafts. */
export default function DraftList({ status }: { status: Status | null }) {
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api
      .drafts()
      .then(setDrafts)
      .catch(() => undefined);
  }, []);
  useEffect(refresh, [refresh]);
  useLiveDrafts({ onDraft: refresh, onDeleted: refresh, onResync: refresh });

  const removeDraft = async (draft: DraftSummary) => {
    const question =
      draft.status === 'accepted'
        ? `Delete the draft "${draft.title}" from the Raspberry Pi? The item stays in the collection and its photos on Drive.`
        : `Delete the draft "${draft.title || 'Untitled'}" and its photos from the Raspberry Pi?`;
    if (!window.confirm(question)) return;
    setError(null);
    try {
      removeDraftJobs(draft.id);
      await api.deleteDraft(draft.id);
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  /** Creates the draft right away; the photos upload in the background. */
  const start = async (files: File[]) => {
    setBusy(true);
    setError(null);
    try {
      const draft = await api.createDraft(model || status?.defaultModel);
      if (files.length) await enqueue(draft.id, files);
      goTo(draft.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-3xl w-full mx-auto p-3 space-y-4">
      <section className="card bg-base-100 border border-base-300 shadow-sm">
        <div className="card-body p-4 gap-3">
          <h2 className="card-title text-base">New item</h2>
          <p className="text-sm opacity-70">
            Take or pick the photos. They start uploading right away, and you can add more, retry or remove them later.
            Then tell the assistant what you know about the item.
          </p>
          <label className={`btn btn-primary ${busy ? 'btn-disabled' : ''}`}>
            {busy ? <span className="loading loading-spinner loading-sm" /> : '📷 Take or choose photos'}
            <input
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              disabled={busy}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (files.length) void start(files);
              }}
            />
          </label>
          <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => start([])}>
              Start without photos
            </button>
            {status && status.models.length > 1 && (
              <select
                className="select select-bordered select-sm sm:w-56 sm:ml-auto"
                value={model || status.defaultModel}
                onChange={(event) => setModel(event.target.value)}
                aria-label="Model"
              >
                {status.models.map((entry) => (
                  <option key={entry}>{entry}</option>
                ))}
              </select>
            )}
          </div>
          {error && <div className="alert alert-error text-sm py-2">{error}</div>}
        </div>
      </section>

      <FixItem model={model} />

      <section className="space-y-2">
        <h2 className="text-sm font-semibold opacity-70 px-1">Drafts</h2>
        {drafts.length === 0 && <p className="text-sm opacity-60 px-1">No drafts.</p>}
        {drafts.map((draft) => (
          <div
            key={draft.id}
            className="flex items-center gap-1 rounded-xl bg-base-100 border border-base-300 hover:border-primary"
          >
            <button
              type="button"
              onClick={() => goTo(draft.id)}
              className="flex-1 min-w-0 flex items-center gap-3 p-2 text-left"
            >
              {draft.previewPhotoId || draft.drivePreviewId ? (
                <img
                  src={
                    draft.previewPhotoId
                      ? `/api/drafts/${draft.id}/photos/${draft.previewPhotoId}?variant=thumb`
                      : driveThumbUrl(draft.drivePreviewId!)
                  }
                  alt=""
                  className="h-14 w-14 object-cover rounded-lg shrink-0 bg-base-300"
                />
              ) : (
                <div className="h-14 w-14 rounded-lg bg-base-300 shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <div className="font-medium truncate">{draft.title || 'Untitled'}</div>
                <div className="text-xs opacity-60 truncate">
                  {draft.photoCount} photo{draft.photoCount === 1 ? '' : 's'}
                  {draft.collection ? ` · ${draft.collection}` : ''} · {new Date(draft.updatedAt).toLocaleString()}
                </div>
              </div>
              {draft.busy && <span className="loading loading-dots loading-sm" />}
              <span className={`badge badge-sm ${draft.status === 'accepted' ? 'badge-success' : 'badge-ghost'}`}>
                {STATUS_LABEL[draft.status]}
              </span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-square text-error mr-1 shrink-0"
              aria-label={`Delete ${draft.title || 'draft'}`}
              title="Delete this draft"
              onClick={() => void removeDraft(draft)}
            >
              ✕
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
