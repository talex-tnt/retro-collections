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
  updateDoc,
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
  /** Firestore document path. */
  path: string;
  name: string;
  description?: string;
  tags: string[];
  collectionId?: string;
  visibility: Visibility;
  imageFolder?: { id?: string; name?: string };
  previewImage?: { id?: string; name?: string };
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
/** Tag icons are stored relative to the website ("/retro-collections/tag-icons/…"). */
const absoluteImageUrl = (value: unknown) => {
  if (typeof value !== 'string' || !value) return null;
  try {
    return new URL(value, config.siteUrl).toString();
  } catch {
    return null;
  }
};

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
            imageUrl: absoluteImageUrl(data.style?.imageUrl),
          },
          order: typeof data.order === 'number' ? data.order : undefined,
          priority: typeof data.priority === 'number' ? data.priority : undefined,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  });

export const listTags = async () => (await listTagDetails()).map((tag) => tag.id);

/**
 * Tag ids are case sensitive: "cib" would be a new tag next to "CIB". Use the
 * spelling of the owner's existing tag when one matches ignoring case; new
 * tags are lowercase. Duplicates are dropped.
 */
export const canonicalTags = async (tags: string[]) => {
  const existing = new Map<string, string>();
  for (const id of await listTags()) existing.set(id.toLowerCase(), id);
  const result = new Map<string, string>();
  for (const raw of tags) {
    const clean = raw.trim().replace(/\s+/g, ' ');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!result.has(key)) result.set(key, existing.get(key) ?? key);
  }
  return Array.from(result.values());
};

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
          path: entry.ref.path,
          name: String(data.name ?? ''),
          description: data.description || undefined,
          tags: Array.isArray(data.tags) ? data.tags : [],
          collectionId: data.collectionId || undefined,
          visibility: entry.ref.path.includes('/private/') ? 'private' : 'public',
          imageFolder: data.metadata?.imageFolder,
          previewImage: data.metadata?.previewImage,
          createdAt: data.createdAt?.toDate?.()?.toISOString?.(),
        } satisfies ItemInfo;
      });
  });

// --- Search -------------------------------------------------------------------

const normalize = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const words = (value: string) => normalize(value).split(' ').filter(Boolean);

/** Edit distance with adjacent swaps, stopping early past `max`. */
const editDistance = (a: string, b: string, max: number) => {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i += 1) rows.push([i]);
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let best = Infinity;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, rows[i - 2][j - 2] + 1);
      }
      rows[i][j] = value;
      best = Math.min(best, value);
    }
    if (best > max) return max + 1;
  }
  return rows[a.length][b.length];
};

/** How well one query word matches an item (0 = not at all). */
const wordScore = (word: string, nameWords: string[], tagWords: string[], initials: string) => {
  let best = 0;
  for (const [candidates, weight] of [
    [nameWords, 1],
    [tagWords, 0.8],
  ] as const) {
    for (const candidate of candidates) {
      let score = 0;
      if (candidate === word) score = 3;
      else if (word.length >= 2 && candidate.startsWith(word)) score = 2;
      else if (word.length >= 3 && candidate.includes(word)) score = 1.5;
      else if (word.length >= 4) {
        const allowed = word.length >= 7 ? 2 : 1;
        if (editDistance(word, candidate, allowed) <= allowed) score = 1.5;
        // a typo in the first letters of a longer word ("zelad" for "zelda...")
        else if (candidate.length > word.length && editDistance(word, candidate.slice(0, word.length), 1) <= 1) score = 1;
      }
      best = Math.max(best, score * weight);
    }
  }
  // Abbreviations: "re" = Resident Evil, "mgs" = Metal Gear Solid.
  if (best < 2 && word.length >= 2 && /^[a-z]+$/.test(word) && initials.includes(word)) best = Math.max(best, 2);
  return best;
};

/**
 * Items matching the query by name or tags, tolerant to partial words, typos,
 * accents and abbreviations. Items matching more of the query words rank first.
 */
export const findSimilarItems = async (text: string, limit = 15) => {
  const query = Array.from(new Set(words(text)));
  if (query.length === 0) return [];
  const items = await listAllItems();
  return items
    .map((item) => {
      const nameWords = words(item.name);
      const tagWords = item.tags.flatMap(words);
      const initials = nameWords.map((word) => word[0]).join('');
      const scores = query.map((word) => wordScore(word, nameWords, tagWords, initials));
      // The whole query also counts as one string ("supermario" for "super mario").
      const joined = normalize(item.name).replace(/ /g, '');
      const glued = query.join('');
      const bonus = glued.length >= 4 && joined.includes(glued) ? 2 : 0;
      const matched = bonus ? query.length : scores.filter((score) => score > 0).length;
      return { item, matched, score: scores.reduce((sum, value) => sum + value, 0) + bonus };
    })
    .filter((entry) => entry.matched > 0 && entry.matched >= Math.ceil(query.length / 2))
    .sort((a, b) => b.matched - a.matched || b.score - a.score || a.item.name.localeCompare(b.item.name))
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

export interface SavedItemFields {
  title: string;
  description: string;
  tags: string[];
}

/** The fields the assistant can change on a saved item; null if it was deleted. */
export const readItem = async (itemPath: string): Promise<SavedItemFields | null> => {
  await ensureSignedIn();
  const snapshot = await getDoc(doc(db, itemPath));
  if (!snapshot.exists()) return null;
  const data = snapshot.data();
  return {
    title: String(data.name ?? ''),
    description: String(data.description ?? ''),
    tags: Array.isArray(data.tags) ? data.tags.filter((tag): tag is string => typeof tag === 'string') : [],
  };
};

export const updateItem = async (itemPath: string, fields: SavedItemFields) => {
  await ensureSignedIn();
  const name = fields.title.trim();
  await updateDoc(doc(db, itemPath), {
    name,
    nameLowercase: name.toLowerCase(),
    nameTokens: tokenizeName(name),
    description: fields.description.trim(),
    tags: fields.tags,
    updatedAt: serverTimestamp(),
  });
  cache.delete('items');
};
