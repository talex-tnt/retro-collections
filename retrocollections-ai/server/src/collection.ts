import {
  addDoc,
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';

import { config } from './config.js';
import { db, ensureSignedIn, userPath, type Visibility } from './firebase.js';

/*
 * Reads and writes the user's collection with the same document shapes the
 * web app uses (see retro-collections-web/src/api/firestore/services).
 */

export interface CollectionInfo {
  id: string;
  name: string;
  visibility: Visibility;
  description?: string;
}

export interface ItemInfo {
  id: string;
  name: string;
  description?: string;
  tags: string[];
  collectionId?: string;
  visibility: Visibility;
  imageFolder?: { id?: string; name?: string };
  createdAt?: string;
}

const tokenizeName = (name: string) =>
  Array.from(new Set(name.trim().toLowerCase().split(/\s+/).filter(Boolean)));

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; value: unknown }>();
const cached = async <T>(key: string, load: () => Promise<T>): Promise<T> => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
};
export const clearCollectionCache = () => cache.clear();

export const listCollections = () =>
  cached('collections', async (): Promise<CollectionInfo[]> => {
    await ensureSignedIn();
    const result: CollectionInfo[] = [];
    for (const visibility of ['public', 'private'] as const) {
      const snapshot = await getDocs(
        query(collection(db, await userPath(visibility, 'collections')), orderBy('nameLowercase'))
      );
      for (const entry of snapshot.docs) {
        const data = entry.data();
        result.push({
          id: entry.id,
          name: String(data.name ?? ''),
          visibility,
          description: data.description || undefined,
        });
      }
    }
    return result;
  });

export interface TagInfo {
  id: string;
  style: { backgroundColor: string | null; foregroundColor: string | null; imageUrl: string | null };
  order?: number;
  priority?: number;
}

/** Tags with their look, as the website draws them (TagBadge). */
export const listTagDetails = () =>
  cached('tags', async (): Promise<TagInfo[]> => {
    await ensureSignedIn();
    const snapshot = await getDocs(collection(db, await userPath('public', 'tags')));
    return snapshot.docs
      .map((entry) => {
        const data = entry.data();
        return {
          id: entry.id,
          style: {
            backgroundColor: data.style?.backgroundColor ?? null,
            foregroundColor: data.style?.foregroundColor ?? null,
            imageUrl: data.style?.imageUrl ?? null,
          },
          order: typeof data.order === 'number' ? data.order : undefined,
          priority: typeof data.priority === 'number' ? data.priority : undefined,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  });

export const listTags = async () => (await listTagDetails()).map((tag) => tag.id);

/** Every item of the user, from all collections (collection-group query). */
export const listAllItems = () =>
  cached('items', async (): Promise<ItemInfo[]> => {
    await ensureSignedIn();
    const snapshot = await getDocs(
      query(collectionGroup(db, 'items'), where('userId', '==', config.userUid))
    );
    const prefix = `main/data/`;
    return snapshot.docs
      .filter((entry) => entry.ref.path.startsWith(prefix))
      .map((entry) => {
        const data = entry.data();
        return {
          id: entry.id,
          name: String(data.name ?? ''),
          description: data.description || undefined,
          tags: Array.isArray(data.tags) ? data.tags : [],
          collectionId: data.collectionId || undefined,
          visibility: entry.ref.path.includes('/private/') ? 'private' : 'public',
          imageFolder: data.metadata?.imageFolder,
          createdAt: data.createdAt?.toDate?.()?.toISOString?.(),
        } satisfies ItemInfo;
      });
  });

/** Items whose name or tags share the most words with the query. */
export const findSimilarItems = async (text: string, limit = 15) => {
  const words = tokenizeName(text).filter((word) => word.length > 1);
  if (words.length === 0) return [];
  const items = await listAllItems();
  return items
    .map((item) => {
      const haystack = new Set([
        ...tokenizeName(item.name),
        ...item.tags.map((tag) => tag.toLowerCase()),
      ]);
      const score = words.filter(
        (word) => haystack.has(word) || item.name.toLowerCase().includes(word)
      ).length;
      return { item, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.item);
};

export const createCollection = async (name: string, visibility: Visibility) => {
  await ensureSignedIn();
  const ref = await addDoc(collection(db, await userPath(visibility, 'collections')), {
    name: name.trim(),
    nameLowercase: name.trim().toLowerCase(),
    nameTokens: tokenizeName(name),
    tags: [],
    userId: config.userUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  clearCollectionCache();
  return { id: ref.id, name: name.trim(), visibility } satisfies CollectionInfo;
};

/** Registers tags that don't exist yet, like the web app's bulk import. */
export const ensureTags = async (tags: string[]) => {
  const known = new Set(await listTags());
  const path = await userPath('public', 'tags');
  for (const tag of tags) {
    if (known.has(tag)) continue;
    const ref = doc(db, path, tag);
    if (!(await getDoc(ref)).exists()) {
      await setDoc(ref, { createdAt: serverTimestamp() });
    }
  }
  cache.delete('tags');
};

export interface NewItem {
  name: string;
  description?: string;
  tags: string[];
  collection: CollectionInfo;
  imageFolder?: { id: string; name: string };
  previewImage?: { id: string; name: string; mimeType?: string };
}

export const createItem = async (item: NewItem) => {
  await ensureSignedIn();
  const isPublic = item.collection.visibility === 'public';
  const path = await userPath(item.collection.visibility, 'collections', item.collection.id, 'items');
  const payload: Record<string, unknown> = {
    name: item.name.trim(),
    nameLowercase: item.name.trim().toLowerCase(),
    nameTokens: tokenizeName(item.name),
    userId: config.userUid,
    collectionId: item.collection.id,
    isPublic,
    tags: item.tags,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (item.description?.trim()) payload.description = item.description.trim();
  if (item.imageFolder) {
    payload.metadata = {
      imageFolder: item.imageFolder,
      previewImage: item.previewImage ?? {},
    };
  }
  const ref = await addDoc(collection(db, path), payload);
  cache.delete('items');
  return { id: ref.id, path: `${path}/${ref.id}` };
};
