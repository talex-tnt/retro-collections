// Types mirror server/src/drafts.ts.

export interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DraftPhoto {
  id: string;
  label: string;
  originalName: string;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  crop: CropBox | null;
  excluded: boolean;
  addedAt: number;
  seenByAi: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'activity' | 'error';
  text: string;
  at: number;
  photoIds?: string[];
  /** A button in the chat that opens another draft (e.g. an item found by the assistant). */
  link?: { draftId: string; label: string; previewId?: string };
}

export interface DraftCollection {
  id?: string;
  name: string;
  visibility: 'public' | 'private';
}

export interface DraftFolder {
  parentId: string;
  parentPath: string;
  /** Missing folders created inside parentId at accept time. */
  newFolders?: string[];
  name: string;
}

export interface Draft {
  id: string;
  createdAt: number;
  updatedAt: number;
  status: 'draft' | 'accepting' | 'accepted';
  model: string;
  busy: boolean;
  title: string;
  description: string;
  tags: string[];
  collection: DraftCollection | null;
  folder: DraftFolder | null;
  previewPhotoId: string | null;
  photos: DraftPhoto[];
  notes: string;
  messages: ChatMessage[];
  accept: {
    itemId?: string;
    itemPath?: string;
    folderId?: string;
    folderName?: string;
    previewId?: string;
    uploaded?: string[];
    error?: string;
    completedAt?: number;
  };
  /** After Accept: title, description and tags as saved in the collection. */
  saved?: { title: string; description: string; tags: string[] };
  /** The saved item was deleted from the collection. */
  itemMissing?: boolean;
}

export const hasUnsavedChanges = (draft: Draft) =>
  Boolean(
    draft.saved &&
      (draft.saved.title !== draft.title ||
        draft.saved.description !== draft.description ||
        draft.saved.tags.join('\n') !== draft.tags.join('\n'))
  );

export interface DraftSummary {
  id: string;
  title: string;
  status: Draft['status'];
  busy: boolean;
  photoCount: number;
  previewPhotoId: string | null;
  collection: string | null;
  updatedAt: number;
  /** Preview on Drive, for drafts of saved items without local photos. */
  drivePreviewId: string | null;
}

export interface Status {
  version: string;
  commit: string;
  env: 'dev' | 'prod';
  models: string[];
  defaultModel: string;
  siteUrl: string;
  missingSetup: string[];
  storage?: { usedMb: number; maxMb: number };
  user?: { uid: string; email: string | null; displayName: string | null; enabled: boolean };
  userError?: string;
  drive?: { connected: boolean; googleEmail?: string | null };
  driveError?: string;
  claudeToken?: { createdAt: string; expiresAt: string; daysLeft: number; renewing: boolean } | null;
}

export interface ItemSummary {
  path: string;
  name: string;
  tags: string[];
  collectionName: string | null;
  createdAt: string | null;
  previewId: string | null;
  siteLink: string | null;
}

export interface TagInfo {
  id: string;
  style: { backgroundColor: string | null; foregroundColor: string | null; imageUrl: string | null };
  order?: number;
  priority?: number;
}

export interface CollectionInfo {
  id: string;
  name: string;
  visibility: 'public' | 'private';
}

const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(path, {
    ...init,
    headers:
      init.body && !(init.body instanceof FormData)
        ? { 'Content-Type': 'application/json', ...init.headers }
        : init.headers,
  });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || response.statusText);
  return body as T;
};

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const api = {
  status: () => request<Status>('/api/status'),
  startClaudeRenewal: () => request<{ url: string }>('/api/claude-token/start', json('POST')),
  finishClaudeRenewal: (code: string) => request<Status['claudeToken']>('/api/claude-token/finish', json('POST', { code })),
  cancelClaudeRenewal: () => request<{ ok: true }>('/api/claude-token/cancel', json('POST')),
  drafts: () => request<DraftSummary[]>('/api/drafts'),
  draft: (id: string) => request<Draft>(`/api/drafts/${id}`),
  createDraft: (model?: string) => request<Draft>('/api/drafts', json('POST', { model })),
  updateDraft: (id: string, patch: Partial<Draft>) => request<Draft>(`/api/drafts/${id}`, json('PATCH', patch)),
  deleteDraft: (id: string) => request<void>(`/api/drafts/${id}`, json('DELETE')),
  addPhotos: (id: string, files: File[]) => {
    const form = new FormData();
    files.forEach((file) => form.append('photos', file, file.name));
    return request<Draft>(`/api/drafts/${id}/photos`, { method: 'POST', body: form });
  },
  updatePhoto: (id: string, photoId: string, patch: Partial<Pick<DraftPhoto, 'rotation' | 'crop' | 'excluded'>>) =>
    request<Draft>(`/api/drafts/${id}/photos/${photoId}`, json('PATCH', patch)),
  deletePhoto: (id: string, photoId: string) => request<Draft>(`/api/drafts/${id}/photos/${photoId}`, json('DELETE')),
  sendMessage: (id: string, text: string) => request<{ ok: true }>(`/api/drafts/${id}/messages`, json('POST', { text })),
  stop: (id: string) => request<{ ok: true }>(`/api/drafts/${id}/stop`, json('POST')),
  accept: (id: string) => request<Draft>(`/api/drafts/${id}/accept`, json('POST')),
  items: (q: string) => request<ItemSummary[]>(`/api/items?q=${encodeURIComponent(q)}`),
  draftFromItem: (path: string, model?: string) => request<Draft>('/api/drafts/from-item', json('POST', { path, model })),
  drivePhotos: (id: string) => request<Array<{ id: string; name: string }>>(`/api/drafts/${id}/drive-photos`),
  saveChanges: (id: string) => request<Draft>(`/api/drafts/${id}/save-changes`, json('POST')),
  collections: (refresh = false) => request<CollectionInfo[]>(`/api/collections${refresh ? '?refresh=1' : ''}`),
  tags: () => request<TagInfo[]>('/api/tags'),
  connectDrive: (returnUrl: string) =>
    request<{ url: string }>('/api/drive/connect', json('POST', { returnUrl })),
  folders: (id?: string) =>
    request<{ id: string; path: string; folders: { id: string; name: string }[] }>(
      `/api/drive/folders${id ? `?id=${encodeURIComponent(id)}` : ''}`
    ),
};

/** URL of a photo; `version` busts the cache after an edit. */
export const photoUrl = (draft: Draft, photo: DraftPhoto, variant: 'thumb' | 'edited' | 'full') =>
  `/api/drafts/${draft.id}/photos/${photo.id}?variant=${variant}&v=${photo.rotation}-${
    photo.crop ? Object.values(photo.crop).map((n) => n.toFixed(4)).join('-') : 'n'
  }`;

/** Small copy of a Drive photo, served (and cached) by the Pi. */
export const driveThumbUrl = (fileId: string, size: 160 | 480 | 1600 = 160) =>
  `/api/drive/thumb/${encodeURIComponent(fileId)}?size=${size}`;

/**
 * Link to a saved item on the website: its collection with the item's details
 * open (retro-collections-web/src/utils/itemLinks.ts; server: links.ts).
 */
export const siteItemLink = (siteUrl: string, itemPath: string | undefined) => {
  const match = itemPath?.match(
    /^main\/data\/[^/]+\/(public|private)\/users\/([^/]+)\/(?:collections\/([^/]+)\/)?items\/([^/]+)$/
  );
  if (!match) return `${siteUrl.replace(/\/$/, '')}/#/my-collectibles`;
  const [, visibility, userId, collectionId, itemId] = match;
  return `${siteUrl.replace(/\/$/, '')}/#/item/${userId}/${visibility}/${collectionId ?? 'spare'}/${itemId}`;
};
