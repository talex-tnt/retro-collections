import { useCallback, useEffect, useMemo, useState } from 'react';

import { api, type DraftSummary, type Status } from './api';
import { goTo } from './App';
import { useLiveDrafts } from './useLiveDrafts';

const STATUS_LABEL: Record<DraftSummary['status'], string> = {
  draft: 'Bozza',
  accepting: 'Salvataggio…',
  accepted: 'Salvato',
};

/** Quick add (photos + prompt) and the list of drafts. */
export default function DraftList({ status }: { status: Status | null }) {
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.drafts().then(setDrafts).catch(() => undefined);
  }, []);
  useEffect(refresh, [refresh]);
  useLiveDrafts({ onDraft: refresh, onDeleted: refresh });

  // Each pick (e.g. one shot from the camera) adds to the photos already chosen.
  const addFiles = (picked: File[]) =>
    setFiles((current) => [
      ...current,
      ...picked.filter(
        (file) => !current.some((entry) => entry.name === file.name && entry.size === file.size && entry.lastModified === file.lastModified)
      ),
    ]);
  const previews = useMemo(() => files.map((file) => ({ file, url: URL.createObjectURL(file) })), [files]);
  useEffect(() => () => previews.forEach((preview) => URL.revokeObjectURL(preview.url)), [previews]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const draft = await api.createDraft(model || status?.defaultModel);
      if (files.length) await api.addPhotos(draft.id, files);
      await api.sendMessage(draft.id, prompt);
      setFiles([]);
      setPrompt('');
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
          <h2 className="card-title text-base">Nuovo item</h2>
          <label className="btn btn-outline btn-primary">
            📷 {files.length ? `Aggiungi altre foto (${files.length})` : 'Scegli o scatta le foto'}
            <input
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(event) => {
                addFiles(Array.from(event.target.files ?? []));
                event.target.value = '';
              }}
            />
          </label>
          {files.length > 0 && (
            <div className="flex gap-2 overflow-x-auto">
              {previews.map(({ file, url }, index) => (
                <div key={url} className="relative shrink-0">
                  <img src={url} alt={file.name} className="h-20 w-20 object-cover rounded-lg border border-base-300" />
                  <button
                    type="button"
                    className="btn btn-circle btn-xs btn-error absolute -top-1 -right-1"
                    aria-label="Togli foto"
                    onClick={() => setFiles((current) => current.filter((_, position) => position !== index))}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            className="textarea textarea-bordered w-full"
            rows={3}
            placeholder='Es. "Crash Bandicoot PAL ita, manca il manuale"'
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div className="flex flex-col sm:flex-row gap-2">
            {status && status.models.length > 1 && (
              <select
                className="select select-bordered select-sm sm:w-56"
                value={model || status.defaultModel}
                onChange={(event) => setModel(event.target.value)}
                aria-label="Modello"
              >
                {status.models.map((entry) => (
                  <option key={entry}>{entry}</option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn btn-primary sm:ml-auto"
              disabled={busy || (files.length === 0 && !prompt.trim())}
              onClick={start}
            >
              {busy ? <span className="loading loading-spinner loading-sm" /> : 'Crea bozza con AI'}
            </button>
          </div>
          {error && <div className="alert alert-error text-sm py-2">{error}</div>}
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold opacity-70 px-1">Bozze</h2>
        {drafts.length === 0 && <p className="text-sm opacity-60 px-1">Nessuna bozza.</p>}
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
              <div className="font-medium truncate">{draft.title || 'Senza titolo'}</div>
              <div className="text-xs opacity-60 truncate">
                {draft.photoCount} foto{draft.collection ? ` · ${draft.collection}` : ''} ·{' '}
                {new Date(draft.updatedAt).toLocaleString('it-IT')}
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
