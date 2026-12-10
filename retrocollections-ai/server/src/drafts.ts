import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

import { config } from './config.js';
import type { CropBox, Rotation } from './images.js';
import type { Visibility } from './firebase.js';

/*
 * Drafts live on disk under DATA_DIR/drafts/<id>/: draft.json plus the
 * metadata-free originals in photos/. One process owns them, so a simple
 * per-draft queue is enough to serialize writes.
 */

export interface DraftPhoto {
  id: string;
  /** Short label the AI and the UI use: p1, p2, ... */
  label: string;
  originalName: string;
  width: number;
  height: number;
  rotation: Rotation;
  crop: CropBox | null;
  /** Left out of the upload (e.g. a photo with private details). */
  excluded: boolean;
  addedAt: number;
  /** Whether the AI has been sent this photo already. */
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
  /** Missing when the AI proposes a new collection. */
  id?: string;
  name: string;
  visibility: Visibility;
}

export interface DraftFolder {
  parentId: string;
  parentPath: string;
  /** Folders to create inside parentId, outermost first, before the item folder. */
  newFolders?: string[];
  /** Item folder name; defaults to the title. */
  name: string;
}

export interface AcceptState {
  collectionId?: string;
  /** Folder that contains the item folder, once newFolders exist. */
  containerId?: string;
  folderId?: string;
  folderName?: string;
  /** Drive ids reserved per photo, so a retry reuses them. */
  fileIds?: Record<string, string>;
  uploaded?: string[];
  itemId?: string;
  itemPath?: string;
  previewId?: string;
  previewName?: string;
  completedAt?: number;
  error?: string;
}

export interface Draft {
  id: string;
  createdAt: number;
  updatedAt: number;
  status: 'draft' | 'accepting' | 'accepted';
  model: string;
  sessionId?: string;
  busy: boolean;
  title: string;
  description: string;
  tags: string[];
  collection: DraftCollection | null;
  folder: DraftFolder | null;
  previewPhotoId: string | null;
  photos: DraftPhoto[];
  /** Things the AI wants the user to check, e.g. a possible duplicate. */
  notes: string;
  messages: ChatMessage[];
  accept: AcceptState;
  /**
   * After Accept: title, description and tags as they are in the collection.
   * The draft can still be edited (by hand or in the chat); "Save changes"
   * writes the differences to the item.
   */
  saved?: { title: string; description: string; tags: string[] };
}

/** True when a saved draft's title, description or tags differ from the item. */
export const hasUnsavedChanges = (draft: Draft) =>
  Boolean(
    draft.saved &&
      (draft.saved.title !== draft.title ||
        draft.saved.description !== draft.description ||
        draft.saved.tags.join('\n') !== draft.tags.join('\n'))
  );

const draftsDir = path.join(config.dataDir, 'drafts');
const draftDir = (id: string) => path.join(draftsDir, id);
const draftFile = (id: string) => path.join(draftDir(id), 'draft.json');
export const photoFile = (draftId: string, photoId: string) =>
  path.join(draftDir(draftId), 'photos', `${photoId}.jpg`);

export const events = new EventEmitter();
events.setMaxListeners(100);

const isValidId = (id: string) => /^[a-zA-Z0-9-]{8,64}$/.test(id);

const queues = new Map<string, Promise<unknown>>();
const serialize = <T>(id: string, task: () => Promise<T>): Promise<T> => {
  const previous = queues.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  queues.set(id, next);
  void next.finally(() => {
    if (queues.get(id) === next) queues.delete(id);
  });
  return next;
};

const writeDraft = async (draft: Draft) => {
  const file = draftFile(draft.id);
  const temp = `${file}.tmp`;
  await writeFile(temp, JSON.stringify(draft, null, 2));
  await rename(temp, file);
  events.emit('draft', draft);
};

export const getDraft = async (id: string): Promise<Draft | null> => {
  if (!isValidId(id)) return null;
  try {
    return JSON.parse(await readFile(draftFile(id), 'utf8')) as Draft;
  } catch {
    return null;
  }
};

export const listDrafts = async () => {
  await mkdir(draftsDir, { recursive: true });
  const ids = await readdir(draftsDir);
  const drafts = (await Promise.all(ids.map(getDraft))).filter((draft): draft is Draft => Boolean(draft));
  return drafts.sort((a, b) => b.updatedAt - a.updatedAt);
};

export const createDraft = async (model: string) => {
  const now = Date.now();
  const draft: Draft = {
    id: randomUUID(),
    createdAt: now,
    updatedAt: now,
    status: 'draft',
    model,
    busy: false,
    title: '',
    description: '',
    tags: [],
    collection: null,
    folder: null,
    previewPhotoId: null,
    photos: [],
    notes: '',
    messages: [],
    accept: {},
  };
  await mkdir(path.join(draftDir(draft.id), 'photos'), { recursive: true });
  await writeDraft(draft);
  return draft;
};

/**
 * A draft for an item that is already in the collection, to fix its title,
 * description or tags from the chat ("Save changes"). It has no local photos:
 * the assistant looks at the Drive folder instead.
 */
export const createDraftForItem = async (
  model: string,
  item: {
    id: string;
    path: string;
    title: string;
    description: string;
    tags: string[];
    collection: DraftCollection;
    imageFolder?: { id?: string; name?: string };
    previewImage?: { id?: string; name?: string };
  }
) => {
  const draft = await createDraft(model);
  return updateDraft(draft.id, (current) => {
    current.status = 'accepted';
    current.title = item.title;
    current.description = item.description;
    current.tags = item.tags;
    current.saved = { title: item.title, description: item.description, tags: item.tags };
    current.collection = item.collection;
    current.accept = {
      itemId: item.id,
      itemPath: item.path,
      folderId: item.imageFolder?.id,
      folderName: item.imageFolder?.name,
      previewId: item.previewImage?.id,
      previewName: item.previewImage?.name,
      completedAt: Date.now(),
    };
  });
};

/** Read-modify-write under the draft's queue. */
export const updateDraft = (id: string, change: (draft: Draft) => void | Promise<void>) =>
  serialize(id, async () => {
    const draft = await getDraft(id);
    if (!draft) throw new Error('Draft not found.');
    await change(draft);
    draft.updatedAt = Date.now();
    await writeDraft(draft);
    return draft;
  });

export const deleteDraft = (id: string) =>
  serialize(id, async () => {
    if (!isValidId(id)) return;
    await rm(draftDir(id), { recursive: true, force: true });
    events.emit('deleted', id);
  });

export const addMessage = (id: string, message: Omit<ChatMessage, 'id' | 'at'>) =>
  updateDraft(id, (draft) => {
    draft.messages.push({ ...message, id: randomUUID(), at: Date.now() });
  });

export const nextPhotoLabel = (draft: Draft) => {
  const used = new Set(draft.photos.map((photo) => photo.label));
  let index = 1;
  while (used.has(`p${index}`)) index += 1;
  return `p${index}`;
};

/** Drafts left "busy" by a crash or restart can be used again. */
export const resetBusyDrafts = async () => {
  for (const draft of await listDrafts()) {
    if (draft.busy || draft.status === 'accepting') {
      await updateDraft(draft.id, (current) => {
        current.busy = false;
        if (current.status === 'accepting') current.status = 'draft';
      });
    }
  }
};

/** A new target folder invalidates a half-done accept that uploaded nothing yet. */
export const resetFolderProgress = (draft: Draft) => {
  if (draft.accept.uploaded?.length) return;
  delete draft.accept.containerId;
  delete draft.accept.folderId;
  delete draft.accept.folderName;
  delete draft.accept.fileIds;
};
