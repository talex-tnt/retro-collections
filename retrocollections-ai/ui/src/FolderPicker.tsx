import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { api } from './api';

type Listing = { id: string; path: string; folders: { id: string; name: string }[] };

/** Browses the Drive folders and returns the one where the item folder goes. */
export default function FolderPicker({
  initialId,
  onPick,
  onClose,
}: {
  initialId?: string;
  onPick: (folder: { id: string; path: string; newFolders?: string[] }) => void;
  onClose: () => void;
}) {
  const [stack, setStack] = useState<string[]>([initialId ?? '']);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const current = stack[stack.length - 1];

  useEffect(() => {
    setListing(null);
    setError(null);
    setFilter('');
    api
      .folders(current || undefined)
      .then(setListing)
      .catch((err: Error) => setError(err.message));
  }, [current]);

  const folders = listing?.folders.filter((folder) => folder.name.toLowerCase().includes(filter.toLowerCase())) ?? [];

  return createPortal(
    <div className="modal modal-open" role="dialog">
      <div className="modal-box w-full max-w-lg h-[85dvh] flex flex-col p-4 gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!listing || listing.id === 'root'}
            onClick={async () => {
              if (stack.length > 1) {
                setStack(stack.slice(0, -1));
                return;
              }
              // Opened deep (e.g. on the current folder): go to the top.
              setStack(['']);
            }}
          >
            ←
          </button>
          <div className="text-sm font-semibold truncate flex-1">{listing ? listing.path || 'Il mio Drive' : '…'}</div>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Chiudi">
            ✕
          </button>
        </div>
        <input
          className="input input-bordered input-sm text-base sm:text-sm"
          placeholder="Filtra"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <div className="flex-1 overflow-y-auto">
          {error && <div className="alert alert-error text-sm">{error}</div>}
          {!listing && !error && <span className="loading loading-spinner" />}
          <ul className="menu w-full">
            {folders.map((folder) => (
              <li key={folder.id}>
                <button type="button" onClick={() => setStack([...stack, folder.id])}>
                  📁 {folder.name}
                </button>
              </li>
            ))}
            {listing && folders.length === 0 && <li className="opacity-60 text-sm p-2">Nessuna sottocartella</li>}
          </ul>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn btn-outline"
            disabled={!listing}
            title="La cartella viene creata solo quando accetti la bozza"
            onClick={() => {
              if (!listing) return;
              const name = window.prompt(`Nuova cartella dentro "${listing.path || 'Il mio Drive'}"`);
              if (name?.trim()) onPick({ id: listing.id, path: listing.path, newFolders: [name.trim()] });
            }}
          >
            + Nuova cartella qui
          </button>
          <button
            type="button"
            className="btn btn-primary flex-1"
            disabled={!listing || listing.id === 'root'}
            onClick={() => listing && onPick({ id: listing.id, path: listing.path })}
          >
            Usa questa cartella
          </button>
        </div>
      </div>
      <button type="button" className="modal-backdrop" onClick={onClose} aria-label="Chiudi" />
    </div>,
    document.body
  );
}
