import { useEffect, useState } from 'react';

import { api, driveThumbUrl, photoUrl, type CollectionInfo, type Draft, type DraftPhoto, type TagInfo } from './api';
import CropEditor from './CropEditor';
import FolderPicker from './FolderPicker';
import TagBadge from './TagBadge';
import { enqueue, remove as removeUpload, retry as retryUpload, type UploadJob } from './uploadQueue';
import { useUploads } from './useUploads';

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
  const [known, setKnown] = useState<TagInfo[]>([]);
  const [input, setInput] = useState('');
  useEffect(() => {
    api.tags().then(setKnown).catch(() => undefined);
  }, []);
  // Tag ids are case sensitive ("CIB"); match them ignoring case, like the server.
  const byKey = new Map(known.map((tag) => [tag.id.toLowerCase(), tag]));
  const lowerTags = tags.map((tag) => tag.toLowerCase());

  const add = (tag: string) => {
    const key = tag.trim().replace(/\s+/g, ' ').toLowerCase();
    if (key && !lowerTags.includes(key)) onChange([...tags, byKey.get(key)?.id ?? key]);
    setInput('');
  };
  const query = input.trim().toLowerCase();
  const suggestions = query
    ? known.filter((tag) => tag.id.toLowerCase().includes(query) && !lowerTags.includes(tag.id.toLowerCase())).slice(0, 10)
    : [];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {tags.length === 0 && <span className="text-xs opacity-60">No tags</span>}
        {tags.map((tag) => (
          <TagBadge
            key={tag}
            tag={tag}
            style={byKey.get(tag.toLowerCase())?.style}
            isNew={known.length > 0 && !byKey.has(tag.toLowerCase())}
            onRemove={disabled ? undefined : (removed) => onChange(tags.filter((entry) => entry !== removed))}
          />
        ))}
      </div>
      {tags.some((tag) => known.length > 0 && !byKey.has(tag.toLowerCase())) && (
        <p className="text-[11px] opacity-60">Dashed tags are new: they are added to your tags when you save.</p>
      )}
      {!disabled && (
        <div className="space-y-2">
          <input
            className="input input-bordered input-sm w-full text-base sm:text-sm"
            placeholder="Add a tag"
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
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((tag) => (
                <TagBadge key={tag.id} tag={tag.id} style={tag.style} onClick={() => add(tag.id)} />
              ))}
            </div>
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
            const name = window.prompt('Name of the new collection', draft.collection?.name ?? '');
            if (name?.trim()) void save({ name: name.trim(), visibility: 'public' });
            return;
          }
          const found = collections.find((entry) => entry.id === id);
          void save(found ? { id: found.id, name: found.name, visibility: found.visibility } : null);
        }}
      >
        <option value="">— Choose a collection —</option>
        {collections.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.name}
            {entry.visibility === 'private' ? ' (private)' : ''}
          </option>
        ))}
        <option value="__new__">
          {draft.collection && !draft.collection.id ? `New: ${draft.collection.name}` : '+ New collection…'}
        </option>
      </select>
      {draft.collection && !draft.collection.id && (
        <p className="text-xs text-warning">The collection "{draft.collection.name}" is created when you save.</p>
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
        {photo.excluded && <span className="badge badge-sm badge-error absolute bottom-1 left-1">Excluded</span>}
        {photo.crop && !photo.excluded && <span className="badge badge-sm badge-info absolute bottom-1 left-1">✂︎</span>}
      </button>
      {!locked && (
        <div className="flex justify-between p-1">
          <button type="button" className="btn btn-xs btn-ghost" title="Crop / rotate" onClick={onEdit}>
            ✂︎
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title="Use as preview"
            disabled={isPreview}
            onClick={() => call(api.updateDraft(draft.id, { previewPhotoId: photo.id }))}
          >
            ★
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title={photo.excluded ? 'Include' : "Exclude (don't upload)"}
            onClick={() => call(api.updatePhoto(draft.id, photo.id, { excluded: !photo.excluded }))}
          >
            {photo.excluded ? '↺' : '⊘'}
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost text-error"
            title="Delete"
            onClick={() => {
              if (window.confirm(`Delete photo ${photo.label}?`)) void call(api.deletePhoto(draft.id, photo.id));
            }}
          >
            🗑
          </button>
        </div>
      )}
    </div>
  );
}

/** A photo still on its way to the Pi. */
function UploadCard({ job }: { job: UploadJob & { url: string } }) {
  const failed = job.status === 'failed';
  return (
    <div className={`rounded-xl border ${failed ? 'border-error' : 'border-base-300'} bg-base-100 overflow-hidden`}>
      <div className="aspect-square bg-base-300 relative">
        <img src={job.url} alt={job.name} className="w-full h-full object-cover opacity-60" />
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center">
          {failed ? (
            <span className="badge badge-error badge-sm">Failed</span>
          ) : job.status === 'uploading' ? (
            <div className="radial-progress text-primary text-xs bg-base-100/80" style={{ '--value': job.progress, '--size': '3rem' } as React.CSSProperties} role="progressbar">
              {job.progress}%
            </div>
          ) : (
            <span className="badge badge-sm">Queued</span>
          )}
          {job.error && <span className="text-[10px] bg-base-100/80 rounded px-1 line-clamp-3">{job.error}</span>}
        </div>
      </div>
      <div className="flex justify-between p-1">
        {failed ? (
          <button type="button" className="btn btn-xs btn-ghost" onClick={() => retryUpload(job.id)}>
            Retry
          </button>
        ) : (
          <span className="text-[10px] opacity-60 px-1 self-center">{(job.size / 1024 / 1024).toFixed(1)} MB</span>
        )}
        <button
          type="button"
          className="btn btn-xs btn-ghost text-error"
          disabled={job.status === 'uploading'}
          title="Remove"
          onClick={() => removeUpload(job.id)}
        >
          ✕
        </button>
      </div>
    </div>
  );
}

/** Photos of a saved item in its Drive folder (read-only), for drafts opened from the collection. */
function DrivePhotos({ draft }: { draft: Draft }) {
  const [photos, setPhotos] = useState<Array<{ id: string; name: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .drivePhotos(draft.id)
      .then(setPhotos)
      .catch((err: Error) => setError(err.message));
  }, [draft.id]);

  if (error) return <p className="text-xs text-error">Could not read the Drive folder: {error}</p>;
  if (!photos) return <span className="loading loading-spinner loading-sm" />;
  if (photos.length === 0) return <p className="text-xs opacity-60">No photos in the Drive folder.</p>;
  return (
    <div className="space-y-1">
      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
        {photos.map((photo) => (
          <a
            key={photo.id}
            href={driveThumbUrl(photo.id, 1600)}
            target="_blank"
            rel="noopener noreferrer"
            className="block aspect-square bg-base-300 rounded-lg overflow-hidden relative"
            title={photo.name}
          >
            <img src={driveThumbUrl(photo.id, 480)} alt={photo.name} loading="lazy" className="w-full h-full object-cover" />
            {photo.id === draft.accept.previewId && (
              <span className="badge badge-xs badge-warning absolute top-1 left-1">★</span>
            )}
          </a>
        ))}
      </div>
      <p className="text-[11px] opacity-60">
        On Drive, in "{draft.accept.folderName}" (read-only here; the assistant can look at them).
      </p>
    </div>
  );
}

export default function DraftPanel({ draft, locked, onError }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pickingFolder, setPickingFolder] = useState(false);
  const uploads = useUploads(draft.id);
  const save = (patch: Partial<Draft>) => api.updateDraft(draft.id, patch).catch((err: Error) => onError(err.message));
  const disabled = locked || draft.busy;
  // Title, description and tags stay editable after Accept ("Save changes").
  const textDisabled = draft.status === 'accepting' || draft.busy;
  const editing = draft.photos.find((photo) => photo.id === editingId);

  return (
    <div className="space-y-3">
      {draft.notes && (
        <div role="alert" className="alert alert-warning text-sm py-2 whitespace-pre-wrap">
          {draft.notes}
        </div>
      )}

      <section className="bg-base-100 border border-base-300 rounded-2xl p-3 space-y-2">
        <div className="flex items-center">
          <h3 className="text-sm font-semibold">Photos</h3>
          {!locked && (
            <label className="btn btn-xs btn-outline btn-primary ml-auto">
              + Add
              <input
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  if (files.length) void enqueue(draft.id, files);
                }}
              />
            </label>
          )}
        </div>
        {draft.photos.length === 0 && uploads.length === 0 && draft.status === 'accepted' && draft.accept.folderId ? (
          <DrivePhotos draft={draft} />
        ) : draft.photos.length === 0 && uploads.length === 0 ? (
          <p className="text-xs opacity-60">No photos.</p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
            {draft.photos.map((photo) => (
              <PhotoCard
                key={photo.id}
                draft={draft}
                photo={photo}
                locked={locked}
                onEdit={() => setEditingId(photo.id)}
                onError={onError}
              />
            ))}
            {uploads.map((job) => (
              <UploadCard key={job.id} job={job} />
            ))}
          </div>
        )}
        <p className="text-[11px] opacity-50">Location (GPS) and other EXIF data are removed from every photo.</p>
      </section>

      <section className="bg-base-100 border border-base-300 rounded-2xl p-3 space-y-3">
        <label className="block space-y-1">
          <span className="text-xs font-semibold opacity-70">Title</span>
          <EditableText value={draft.title} disabled={textDisabled} onSave={(title) => save({ title })} />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold opacity-70">Description</span>
          <EditableText
            value={draft.description}
            multiline
            disabled={textDisabled}
            onSave={(description) => save({ description })}
          />
        </label>
        <div className="space-y-1">
          <span className="text-xs font-semibold opacity-70">Tags</span>
          <TagEditor tags={draft.tags} disabled={textDisabled} onChange={(tags) => save({ tags })} />
        </div>
        <div className="space-y-1">
          <span className="text-xs font-semibold opacity-70">Collection</span>
          <CollectionPicker draft={draft} disabled={disabled} onError={onError} />
        </div>
        <div className="space-y-1">
          <span className="text-xs font-semibold opacity-70">Drive folder</span>
          <button
            type="button"
            className="btn btn-sm btn-block justify-start font-normal"
            disabled={disabled}
            onClick={() => setPickingFolder(true)}
          >
            {draft.folder ? `📁 ${draft.folder.parentPath || 'My Drive'}` : 'Choose where to create the folder'}
          </button>
          {draft.folder?.newFolders && draft.folder.newFolders.length > 0 && (
            <div className="alert alert-warning text-xs py-2 flex items-center">
              <span className="flex-1">
                Will also create: <b>{draft.folder.newFolders.join(' / ')}</b>
              </span>
              {!disabled && (
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => draft.folder && save({ folder: { ...draft.folder, newFolders: [] } })}
                >
                  Don't create
                </button>
              )}
            </div>
          )}
          {draft.folder && (
            <EditableText
              value={draft.folder.name}
              disabled={disabled}
              placeholder="Name of the item folder (default: title)"
              onSave={(name) => draft.folder && save({ folder: { ...draft.folder, name } })}
            />
          )}
          {draft.status === 'accepted' && draft.accept.folderName && (
            <p className="text-xs opacity-70">Created: {draft.accept.folderName}</p>
          )}
        </div>
      </section>

      {editing && (
        <CropEditor draft={draft} photo={editing} onClose={() => setEditingId(null)} onError={onError} />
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
