import { mkdir, readFile, rename, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { config } from './config.js';
import { downloadFile, driveFetchJson, FOLDER_MIME, listChildren } from './drive.js';
import { renderPhoto } from './images.js';

/*
 * Small JPEG copies of Drive photos (read-only), for the page: search results,
 * drafts of saved items, the chat's "Open" buttons. Cached in
 * DATA_DIR/cache/thumbs (counted in DATA_MAX_MB, pruned by housekeeping).
 */

export const THUMB_SIZES = [160, 480, 1600] as const;
const ID = /^[A-Za-z0-9_-]{10,200}$/;

export const cacheDir = () => path.join(config.dataDir, 'cache');
const thumbsDir = () => path.join(cacheDir(), 'thumbs');

export const isDriveId = (id: string) => ID.test(id);

const pickSize = (requested: number) => THUMB_SIZES.find((size) => size >= requested) ?? THUMB_SIZES.at(-1)!;

/** Drive's own thumbnail at the given size, if the file has one. */
const driveThumbnail = async (fileId: string, size: number) => {
  try {
    const { thumbnailLink } = await driveFetchJson<{ thumbnailLink?: string }>(
      `/files/${encodeURIComponent(fileId)}?fields=thumbnailLink`
    );
    if (!thumbnailLink) return null;
    const response = await fetch(thumbnailLink.replace(/=s\d+$/, '') + `=s${size}`);
    if (!response.ok) return null;
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return null;
  }
};

const pending = new Map<string, Promise<Buffer>>();

export const getThumbnail = (fileId: string, requested: number) => {
  if (!isDriveId(fileId)) throw new Error('Invalid file id.');
  const size = pickSize(requested);
  const key = `${fileId}-${size}`;
  const running = pending.get(key);
  if (running) return running;

  const task = (async () => {
    const file = path.join(thumbsDir(), `${key}.jpg`);
    try {
      const cached = await readFile(file);
      const now = new Date();
      await utimes(file, now, now).catch(() => undefined); // keeps it out of the pruning
      return cached;
    } catch {
      // not cached yet
    }
    // Drive's thumbnail is much smaller to fetch than the original photo.
    const source = (await driveThumbnail(fileId, size)) ?? (await downloadFile(fileId));
    const rendered = await renderPhoto(source, { rotation: 0, crop: null }, { maxSize: size, quality: 80 });
    await mkdir(thumbsDir(), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, rendered.data);
    await rename(temp, file);
    return rendered.data;
  })().finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
};

/** Images in a Drive folder, the preview first. */
export const folderPhotos = async (folderId: string, previewId?: string) => {
  const files = (await listChildren(folderId, false)).filter(
    (file) => file.mimeType !== FOLDER_MIME && file.mimeType.startsWith('image/')
  );
  const rank = (id: string) => (id === previewId ? 0 : 1);
  return files
    .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name))
    .map(({ id, name }) => ({ id, name }));
};
