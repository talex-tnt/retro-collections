import { useEffect, useState } from 'react';

import { api, photoUrl, type CollectionInfo, type Draft, type DraftPhoto } from './api';
import CropEditor from './CropEditor';
import FolderPicker from './FolderPicker';

type Props = { draft: Draft; locked: boolean; onError: (message: string | null) => void };

/** Text field that edits locally and saves on blur, so live updates don't fight typing. */
function EditableText({
  value,
  onSave,
  multiline,
  disabled,
  placeholder,
}: {
  value: string;
  onSave: (value: string) => void;
  multiline?: boolean;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [local, setLocal] = useState(value);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setLocal(value);
  }, [value, focused]);

  const common = {
    value: local,
    disabled,
    placeholder,
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false);
      if (local !== value) onSave(local);
    },
  };
  return multiline ? (
    <textarea
      {...common}
      className="textarea textarea-bordered w-full text-base sm:text-sm"
      rows={4}
      onChange={(event) => setLocal(event.target.value)}
    />
  ) : (
    <input
      {...common}
      className="input input-bordered w-full text-base sm:text-sm"
      onChange={(event) => setLocal(event.target.value)}
    />
  );
}

function TagEditor({ tags, disabled, onChange }: { tags: string[]; disabled: boolean; onChange: (tags: string[]) => void }) {
  const [known, setKnown] = useState<string[]>([]);
  const [input, setInput] = useState('');
  useEffect(() => {
    api.tags().then(setKnown).catch(() => undefined);
  }, []);

  const add = (tag: string) => {
    const clean = tag.trim().toLowerCase();
    if (clean && !tags.includes(clean)) onChange([...tags, clean]);
    setInput('');
  };
  const suggestions = input.trim()
    ? known.filter((tag) => tag.includes(input.trim().toLowerCase()) && !tags.includes(tag)).slice(0, 8)
    : [];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {tags.length === 0 && <span className="text-xs opacity-60">Nessun tag</span>}
        {tags.map((tag) => (
          <span key={tag} className={`badge gap-1 ${known.includes(tag) ? 'badge-neutral' : 'badge-warning'}`} title={known.includes(tag) ? '' : 'Tag nuovo'}>
            {tag}
            {!disabled && (
              <button type="button" aria-label={`Rimuovi ${tag}`} onClick={() => onChange(tags.filter((entry) => entry !== tag))}>
                ✕
              </button>
            )}
          </span>
        ))}
      </div>
      {!disabled && (
        <div className="relative">
          <input
            className="input input-bordered input-sm w-full text-base sm:text-sm"
            placeholder="Aggiungi tag"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ',') {
                event.preventDefault();
                add(input);
              }
            }}
          />
          {suggestions.length > 0 && (
            <ul className="menu menu-sm bg-base-200 rounded-box absolute z-10 w-full mt-1 shadow">
              {suggestions.map((tag) => (
                <li key={tag}>
                  <button type="button" onClick={() => add(tag)}>
                    {tag}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function CollectionPicker({ draft, disabled, onError }: { draft: Draft; disabled: boolean; onError: Props['onError'] }) {
  const [collections, setCollections] = useState<CollectionInfo[]>([]);
  useEffect(() => {
    api.collections().then(setCollections).catch((err: Error) => onError(err.message));
  }, [onError]);

  const value = draft.collection?.id ?? (draft.collection ? '__new__' : '');
  const save = (collection: Draft['collection']) =>
    api.updateDraft(draft.id, { collection }).catch((err: Error) => onError(err.message));

  return (
    <div className="space-y-2">
      <select
        className="select select-bordered w-full text-base sm:text-sm"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const id = event.target.value;
          if (id === '__new__') {
            const name = window.prompt('Nome della nuova collezione', draft.collection?.name ?? '');
            if (name?.trim()) void save({ name: name.trim(), visibility: 'public' });
            return;
          }
          const found = collections.find((entry) => entry.id === id);
          void save(found ? { id: found.id, name: found.name, visibility: found.visibility } : null);
        }}
      >
        <option value="">— Scegli una collezione —</option>
        {collections.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.name}
            {entry.visibility === 'private' ? ' (privata)' : ''}
          </option>
        ))}
        <option value="__new__">
          {draft.collection && !draft.collection.id ? `Nuova: ${draft.collection.name}` : '+ Nuova collezione…'}
        </option>
      </select>
      {draft.collection && !draft.collection.id && (
        <p className="text-xs text-warning">La collezione "{draft.collection.name}" verrà creata quando accetti.</p>
      )}
    </div>
  );
}

function PhotoCard({
  draft,
  photo,
  locked,
  onEdit,
  onError,
}: {
  draft: Draft;
  photo: DraftPhoto;
  locked: boolean;
  onEdit: () => void;
  onError: Props['onError'];
}) {
  const isPreview = draft.previewPhotoId === photo.id;
  const call = (task: Promise<unknown>) => task.catch((err: Error) => onError(err.message));
  return (
    <div className={`rounded-xl border ${isPreview ? 'border-primary' : 'border-base-300'} bg-base-100 overflow-hidden`}>
      <button type="button" className="block w-full aspect-square bg-base-300 relative" onClick={onEdit} disabled={locked}>
        <img
          src={photoUrl(draft, photo, 'thumb')}
          alt={photo.label}
          className={`w-full h-full object-contain ${photo.excluded ? 'opacity-30 grayscale' : ''}`}
        />
        <span className="badge badge-sm absolute top-1 left-1">{photo.label}</span>
        {isPreview && <span className="badge badge-sm badge-primary absolute top-1 right-1">Preview</span>}
        {photo.excluded && <span className="badge badge-sm badge-error absolute bottom-1 left-1">Esclusa</span>}
        {photo.crop && !photo.excluded && <span className="badge badge-sm badge-info absolute bottom-1 left-1">✂︎</span>}
      </button>
      {!locked && (
        <div className="flex justify-between p-1">
          <button type="button" className="btn btn-xs btn-ghost" title="Ritaglia / ruota" onClick={onEdit}>
            ✂︎
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title="Usa come preview"
            disabled={isPreview}
            onClick={() => call(api.updateDraft(draft.id, { previewPhotoId: photo.id }))}
          >
            ★
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title={photo.excluded ? 'Includi' : 'Escludi dal caricamento'}
            onClick={() => call(api.updatePhoto(draft.id, photo.id, { excluded: !photo.excluded }))}
          >
            {photo.excluded ? '↺' : '⊘'}
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost text-error"
            title="Elimina"
            onClick={() => {
              if (window.confirm(`Eliminare la foto ${photo.label}?`)) void call(api.deletePhoto(draft.id, photo.id));
            }}
          >
            🗑
          </button>
        </div>
      )}
    </div>
  );
}

export default function DraftPanel({ draft, locked, onError }: Props) {
  const [editing, setEditing] = useState<DraftPhoto | null>(null);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [uploading, setUploading] = useState(false);
  const save = (patch: Partial<Draft>) => api.updateDraft(draft.id, patch).catch((err: Error) => onError(err.message));
  const disabled = locked || draft.busy;

  const addPhotos = async (files: File[]) => {
    if (!files.length) return;
    setUploading(true);
    try {
      await api.addPhotos(draft.id, files);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-3">
      {draft.notes && (
        <div role="alert" className="alert alert-warning text-sm py-2 whitespace-pre-wrap">
          {draft.notes}
        </div>
      )}

      <section className="bg-base-100 border border-base-300 rounded-2xl p-3 space-y-2">
        <div className="flex items-center">
          <h3 className="text-sm font-semibold">Foto</h3>
          {!locked && (
            <label className="btn btn-xs btn-outline btn-primary ml-auto">
              {uploading ? <span className="loading loading-spinner loading-xs" /> : '+ Aggiungi'}
              <input
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(event) => {
                  void addPhotos(Array.from(event.target.files ?? []));
                  event.target.value = '';
                }}
              />
            </label>
          )}
        </div>
        {draft.photos.length === 0 ? (
          <p className="text-xs opacity-60">Nessuna foto.</p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
            {draft.photos.map((photo) => (
              <PhotoCard
                key={photo.id}
                draft={draft}
                photo={photo}
                locked={locked}
                onEdit={() => setEditing(photo)}
                onError={onError}
              />
            ))}
          </div>
        )}
        <p className="text-[11px] opacity-50">GPS ed EXIF vengono rimossi da tutte le foto.</p>
      </section>

      <section className="bg-base-100 border border-base-300 rounded-2xl p-3 space-y-3">
        <label className="block space-y-1">
          <span className="text-xs font-semibold opacity-70">Titolo</span>
          <EditableText value={draft.title} disabled={disabled} onSave={(title) => save({ title })} />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold opacity-70">Descrizione</span>
          <EditableText
            value={draft.description}
            multiline
            disabled={disabled}
            onSave={(description) => save({ description })}
          />
        </label>
        <div className="space-y-1">
          <span className="text-xs font-semibold opacity-70">Tag</span>
          <TagEditor tags={draft.tags} disabled={disabled} onChange={(tags) => save({ tags })} />
        </div>
        <div className="space-y-1">
          <span className="text-xs font-semibold opacity-70">Collezione</span>
          <CollectionPicker draft={draft} disabled={disabled} onError={onError} />
        </div>
        <div className="space-y-1">
          <span className="text-xs font-semibold opacity-70">Cartella su Drive</span>
          <button
            type="button"
            className="btn btn-sm btn-block justify-start font-normal"
            disabled={disabled}
            onClick={() => setPickingFolder(true)}
          >
            {draft.folder ? `📁 ${draft.folder.parentPath || 'Il mio Drive'}` : 'Scegli dove creare la cartella'}
          </button>
          {draft.folder?.newFolders && draft.folder.newFolders.length > 0 && (
            <div className="alert alert-warning text-xs py-2 flex items-center">
              <span className="flex-1">
                Verrà creata anche: <b>{draft.folder.newFolders.join(' / ')}</b>
              </span>
              {!disabled && (
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => draft.folder && save({ folder: { ...draft.folder, newFolders: [] } })}
                >
                  Non crearla
                </button>
              )}
            </div>
          )}
          {draft.folder && (
            <EditableText
              value={draft.folder.name}
              disabled={disabled}
              placeholder="Nome della nuova cartella (default: titolo)"
              onSave={(name) => draft.folder && save({ folder: { ...draft.folder, name } })}
            />
          )}
          {draft.status === 'accepted' && draft.accept.folderName && (
            <p className="text-xs opacity-70">Creata: {draft.accept.folderName}</p>
          )}
        </div>
      </section>

      {editing && (
        <CropEditor
          draft={draft}
          photo={draft.photos.find((photo) => photo.id === editing.id) ?? editing}
          onClose={() => setEditing(null)}
          onError={onError}
        />
      )}
      {pickingFolder && (
        <FolderPicker
          initialId={draft.folder?.parentId}
          onClose={() => setPickingFolder(false)}
          onPick={(folder) => {
            void save({
              folder: {
                parentId: folder.id,
                parentPath: folder.path,
                newFolders: folder.newFolders,
                name: draft.folder?.name || draft.title,
              },
            });
            setPickingFolder(false);
          }}
        />
      )}
    </div>
  );
}
