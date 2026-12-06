import { readFile } from 'node:fs/promises';

import { createCollection, createItem, ensureTags, listCollections } from './collection.js';
import { config } from './config.js';
import { createFolder, fileExists, generateIds, listChildren, uploadFile } from './drive.js';
import { getDraft, photoFile, updateDraft, type Draft } from './drafts.js';
import { renderPhoto } from './images.js';

/*
 * Saves an accepted draft: new collection if proposed, Drive folder, photos
 * (rotated, cropped, metadata-free), new tags, item. Every step records its
 * result in draft.accept and Drive ids are reserved up front, so running it
 * again after a failure continues where it stopped without duplicates.
 */

const safeName = (value: string) =>
  value.replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim();

/** Appends " - 1", " - 2"... until the name is free, like the web app. */
const uniqueFolderName = (name: string, existing: string[]) => {
  const taken = new Set(existing.map((entry) => entry.trim().toLowerCase()));
  const base = name.trim() || 'New item';
  let candidate = base;
  for (let counter = 1; taken.has(candidate.toLowerCase()); counter += 1) {
    candidate = `${base} - ${counter}`;
  }
  return candidate;
};

export const validateForAccept = (draft: Draft) => {
  const problems: string[] = [];
  if (!draft.title.trim()) problems.push('the title is missing');
  if (!draft.collection) problems.push('the collection is missing');
  const photos = draft.photos.filter((photo) => !photo.excluded);
  if (photos.length > 0 && !draft.folder) problems.push('the Drive folder is missing');
  return problems;
};

const record = (draftId: string, change: (accept: Draft['accept']) => void) =>
  updateDraft(draftId, (draft) => change(draft.accept));

export const acceptDraft = async (draftId: string) => {
  const initial = await getDraft(draftId);
  if (!initial) throw new Error('Draft not found.');
  if (initial.status === 'accepted') return initial;
  const problems = validateForAccept(initial);
  if (problems.length) throw new Error(`Can't save: ${problems.join(', ')}.`);

  await updateDraft(draftId, (draft) => {
    draft.status = 'accepting';
    draft.accept.error = undefined;
  });

  try {
    let draft = (await getDraft(draftId))!;
    const photos = draft.photos.filter((photo) => !photo.excluded);
    const previewId =
      photos.find((photo) => photo.id === draft.previewPhotoId)?.id ?? photos[0]?.id;
    // Preview first, then the others in order: Preview.jpg, IMG_001.jpg, ...
    const ordered = [
      ...photos.filter((photo) => photo.id === previewId),
      ...photos.filter((photo) => photo.id !== previewId),
    ];

    // 1. Collection
    let collection = draft.collection!;
    if (draft.accept.collectionId) {
      collection = { ...collection, id: draft.accept.collectionId };
    } else if (!collection.id) {
      const existing = (await listCollections()).find(
        (entry) => entry.name.toLowerCase() === collection.name.toLowerCase()
      );
      const created = existing ?? (await createCollection(collection.name, collection.visibility));
      collection = { id: created.id, name: created.name, visibility: created.visibility };
      await record(draftId, (accept) => {
        accept.collectionId = created.id;
      });
      await updateDraft(draftId, (current) => {
        current.collection = collection;
      });
    }

    // 2. Drive folder and photos
    let imageFolder: { id: string; name: string } | undefined;
    let previewImage: { id: string; name: string; mimeType: string } | undefined;
    const target = draft.folder;
    if (ordered.length > 0 && target) {
      // Folders the owner agreed to create (e.g. a missing platform folder),
      // nested inside the chosen parent; an existing one with the same name
      // is reused.
      let containerId: string = draft.accept.containerId ?? '';
      if (!containerId) {
        let current: string = target.parentId;
        for (const name of target.newFolders ?? []) {
          const clean = safeName(name);
          if (!clean) continue;
          const children = await listChildren(current);
          const existing = children.find((entry) => entry.name.trim().toLowerCase() === clean.toLowerCase());
          current = existing ? existing.id : (await createFolder(clean, current)).id;
        }
        containerId = current;
        draft = await record(draftId, (accept) => {
          accept.containerId = current;
        });
      }

      if (!draft.accept.folderId || !draft.accept.fileIds) {
        const siblings = await listChildren(containerId);
        const folderName = uniqueFolderName(
          safeName(target.name || draft.title),
          siblings.map((entry) => entry.name)
        );
        const ids = await generateIds(ordered.length + 1);
        await record(draftId, (accept) => {
          accept.folderId = ids[0];
          accept.folderName = folderName;
          accept.fileIds = Object.fromEntries(ordered.map((photo, index) => [photo.id, ids[index + 1]]));
          accept.uploaded = [];
        });
        draft = (await getDraft(draftId))!;
      }
      // Photos added after a failed attempt get their ids now.
      const missing = ordered.filter((photo) => !draft.accept.fileIds?.[photo.id]);
      if (missing.length) {
        const ids = await generateIds(missing.length);
        draft = await record(draftId, (accept) => {
          accept.fileIds = {
            ...accept.fileIds,
            ...Object.fromEntries(missing.map((photo, index) => [photo.id, ids[index]])),
          };
        });
      }
      const { folderId, folderName, fileIds } = draft.accept as Required<Draft['accept']>;

      if (!(await fileExists(folderId))) {
        await createFolder(folderName, containerId, folderId);
      }
      imageFolder = { id: folderId, name: folderName };

      for (const [index, photo] of ordered.entries()) {
        const driveId = fileIds[photo.id];
        const name = photo.id === previewId ? 'Preview.jpg' : `IMG_${String(index).padStart(3, '0')}.jpg`;
        if (photo.id === previewId) previewImage = { id: driveId, name, mimeType: 'image/jpeg' };
        if (draft.accept.uploaded?.includes(photo.id)) continue;
        if (!(await fileExists(driveId))) {
          const rendered = await renderPhoto(
            await readFile(photoFile(draftId, photo.id)),
            { rotation: photo.rotation, crop: photo.crop },
            { maxSize: config.driveImageMaxSize, quality: 92 }
          );
          await uploadFile({ id: driveId, parentId: folderId, name, mimeType: rendered.mimeType, data: rendered.data });
        }
        draft = await record(draftId, (accept) => {
          accept.uploaded = [...(accept.uploaded ?? []), photo.id];
        });
      }
      await record(draftId, (accept) => {
        accept.previewId = previewImage?.id;
        accept.previewName = previewImage?.name;
      });
    }

    // 3. Tags and item
    draft = (await getDraft(draftId))!;
    if (!draft.accept.itemId) {
      await ensureTags(draft.tags);
      const item = await createItem({
        name: draft.title,
        description: draft.description,
        tags: draft.tags,
        collection: { id: collection.id!, name: collection.name, visibility: collection.visibility },
        imageFolder,
        previewImage,
      });
      await record(draftId, (accept) => {
        accept.itemId = item.id;
        accept.itemPath = item.path;
      });
    }

    return await updateDraft(draftId, (current) => {
      current.status = 'accepted';
      current.accept.completedAt = Date.now();
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await updateDraft(draftId, (current) => {
      current.status = 'draft';
      current.accept.error = message;
    });
    throw error;
  }
};
