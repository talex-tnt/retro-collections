import { useCallback, useEffect, useState } from 'react';

import { api, type DraftSummary, type Status } from './api';
import { goTo } from './App';
import { enqueue } from './uploadQueue';
import { useLiveDrafts } from './useLiveDrafts';

const STATUS_LABEL: Record<DraftSummary['status'], string> = {
  draft: 'Draft',
  accepting: 'Saving…',
  accepted: 'Saved',
};

/** Starts a new item from photos, and lists the drafts. */
export default function DraftList({ status }: { status: Status | null }) {
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.drafts().then(setDrafts).catch(() => undefined);
  }, []);
  useEffect(refresh, [refresh]);
  useLiveDrafts({ onDraft: refresh, onDeleted: refresh });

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
            Take or pick the photos. They start uploading right away, and you can add more, retry or remove them
            later. Then tell the assistant what you know about the item.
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

      <section className="space-y-2">
        <h2 className="text-sm font-semibold opacity-70 px-1">Drafts</h2>
        {drafts.length === 0 && <p className="text-sm opacity-60 px-1">No drafts.</p>}
        {drafts.map((draft) => (
          <button
            type="button"
            key={draft.id}
            onClick={() => goTo(draft.id)}
            className="w-full flex items-center gap-3 p-2 rounded-xl bg-base-100 border border-base-300 hover:border-primary text-left"
          >
            {draft.previewPhotoId ? (
              <img
                src={`/api/drafts/${draft.id}/photos/${draft.previewPhotoId}?variant=thumb`}
                alt=""
                className="h-14 w-14 object-cover rounded-lg shrink-0"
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
        ))}
      </section>
    </div>
  );
}
