import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';

import { acceptDraft, openItemDraft, saveChanges, syncFromItem, validateForAccept } from './accept.js';
import { isRunning, runTurn, stopTurn } from './agent.js';
import {
  canonicalTags,
  clearCollectionCache,
  findSimilarItems,
  listAllItems,
  listCollections,
  listTagDetails,
} from './collection.js';
import { cancelClaudeRenewal, claudeTokenStatus, finishClaudeRenewal, startClaudeRenewal } from './claudeAuth.js';
import { config, missingSetup } from './config.js';
import { driveStatus, folderPath, listChildren, startDriveConnect } from './drive.js';
import {
  addMessage,
  createDraft,
  events,
  getDraft,
  listDrafts,
  nextPhotoLabel,
  photoFile,
  resetBusyDrafts,
  resetFolderProgress,
  updateDraft,
  type Draft,
} from './drafts.js';
import { getSignedInUser } from './firebase.js';
import { siteItemLink } from './links.js';
import { folderPhotos, getThumbnail, isDriveId } from './thumbs.js';
import { ensureSpaceFor, removeDraft, startHousekeeping, StorageFullError, storageStatus } from './housekeeping.js';
import { ingestPhoto, normalizeCrop, renderPhoto, type Rotation } from './images.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 40 * 1024 * 1024, files: 30 },
});

type Handler = (req: Request, res: Response) => Promise<unknown>;
const route = (handler: Handler) => (req: Request, res: Response, next: NextFunction) => {
  handler(req, res).catch(next);
};

const loadDraft = async (req: Request, res: Response) => {
  const draft = await getDraft(String(req.params.id));
  if (!draft) res.status(404).json({ error: 'Draft not found.' });
  return draft;
};

const isEditable = (draft: Draft, res: Response) => {
  if (draft.status !== 'draft') {
    res.status(409).json({ error: 'The draft is saved or being saved.' });
    return false;
  }
  return true;
};

/** Saved drafts still take chat messages and title/description/tag edits. */
const isChattable = (draft: Draft, res: Response) => {
  if (draft.status === 'accepting') {
    res.status(409).json({ error: 'The draft is being saved.' });
    return false;
  }
  return true;
};

const summary = (draft: Draft) => ({
  id: draft.id,
  title: draft.title,
  status: draft.status,
  busy: draft.busy,
  photoCount: draft.photos.length,
  previewPhotoId: draft.previewPhotoId ?? draft.photos[0]?.id ?? null,
  collection: draft.collection?.name ?? null,
  updatedAt: draft.updatedAt,
  itemPath: draft.accept.itemPath,
  // Drafts of saved items opened from the collection have no local photos.
  drivePreviewId: draft.photos.length === 0 ? (draft.accept.previewId ?? null) : null,
});

// --- Health and status --------------------------------------------------

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    name: 'retrocollections-ai',
    version: config.version,
    commit: config.commit,
    buildDate: config.buildDate,
    env: config.appEnv,
    missingSetup: missingSetup(),
  });
});

app.get(
  '/api/status',
  route(async (_req, res) => {
    const missing = missingSetup();
    const status: Record<string, unknown> = {
      version: config.version,
      commit: config.commit,
      env: config.appEnv,
      models: config.models,
      defaultModel: config.defaultModel,
      siteUrl: config.siteUrl,
      missingSetup: missing,
      storage: await storageStatus(),
      claudeToken: claudeTokenStatus(),
    };
    if (missing.length === 0) {
      try {
        status.user = await getSignedInUser();
      } catch (error) {
        status.userError = error instanceof Error ? error.message : String(error);
      }
      try {
        status.drive = await driveStatus();
      } catch (error) {
        status.driveError = error instanceof Error ? error.message : String(error);
      }
    }
    res.json(status);
  })
);

// --- Claude token renewal (see claudeAuth.ts) --------------------------------

app.post(
  '/api/claude-token/start',
  route(async (_req, res) => {
    res.json(await startClaudeRenewal());
  })
);

app.post(
  '/api/claude-token/finish',
  route(async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    try {
      res.json(await finishClaudeRenewal(code));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

app.post(
  '/api/claude-token/cancel',
  route(async (_req, res) => {
    cancelClaudeRenewal();
    res.json({ ok: true });
  })
);

// --- Collection data for the manual pickers ------------------------------

app.get(
  '/api/collections',
  route(async (req, res) => {
    if (req.query.refresh) clearCollectionCache();
    res.json(await listCollections());
  })
);

app.get('/api/tags', route(async (_req, res) => res.json(await listTagDetails())));

app.get(
  '/api/drive/folders',
  route(async (req, res) => {
    const id = String(req.query.id || config.driveRootFolderId);
    const [children, pathText] = await Promise.all([listChildren(id), id === 'root' ? '' : folderPath(id)]);
    res.json({ id, path: pathText, folders: children.map(({ id: childId, name }) => ({ id: childId, name })) });
  })
);

// Small copies of Drive photos (read-only, cached): see thumbs.ts.
app.get(
  '/api/drive/thumb/:id',
  route(async (req, res) => {
    const id = String(req.params.id);
    if (!isDriveId(id)) return res.status(400).json({ error: 'Invalid file id.' });
    const image = await getThumbnail(id, Number(req.query.size) || 160);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(image);
  })
);

app.post(
  '/api/drive/connect',
  route(async (req, res) => {
    const returnUrl = String(req.body?.returnUrl ?? '');
    res.json({ url: await startDriveConnect(returnUrl) });
  })
);

// --- Drafts --------------------------------------------------------------

// --- Existing items (to fix them from the chat) ---------------------------------

app.get(
  '/api/items',
  route(async (req, res) => {
    const q = String(req.query.q ?? '').trim();
    if (req.query.refresh) clearCollectionCache();
    const items = q
      ? await findSimilarItems(q, 20)
      : [...(await listAllItems())].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')).slice(0, 20);
    const names = new Map((await listCollections()).map((entry) => [entry.id, entry.name]));
    res.json(
      items.map((item) => ({
        path: item.path,
        name: item.name,
        tags: item.tags,
        collectionName: item.collectionId ? (names.get(item.collectionId) ?? null) : null,
        previewId: item.previewImage?.id ?? null,
        siteLink: siteItemLink(item.path),
        createdAt: item.createdAt ?? null,
      }))
    );
  })
);

app.post(
  '/api/drafts/from-item',
  route(async (req, res) => {
    const itemPath = String(req.body?.path ?? '');
    const model =
      typeof req.body?.model === 'string' && config.models.includes(req.body.model) ? req.body.model : config.defaultModel;
    try {
      res.json(await openItemDraft({ path: itemPath }, model));
    } catch (error) {
      res.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

app.get('/api/drafts', route(async (_req, res) => res.json((await listDrafts()).map(summary))));

app.post(
  '/api/drafts',
  route(async (req, res) => {
    const model = config.models.includes(req.body?.model) ? req.body.model : config.defaultModel;
    res.status(201).json(await createDraft(model));
  })
);

app.get(
  '/api/drafts/:id',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft) return;
    if (draft.status === 'accepted' && !draft.busy) {
      // Show the item as it is now (it may have been edited on the website).
      const exists = await syncFromItem(draft.id).catch(() => true);
      const fresh = (await getDraft(draft.id)) ?? draft;
      return res.json(exists ? fresh : { ...fresh, itemMissing: true });
    }
    res.json(draft);
  })
);

app.patch(
  '/api/drafts/:id',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft || !isChattable(draft, res)) return;
    const body = req.body as Partial<Draft>;
    const saved = draft.status === 'accepted';
    if (saved && (body.collection !== undefined || body.folder !== undefined || body.previewPhotoId !== undefined)) {
      return res.status(409).json({
        error: 'The item is already saved: change photos, collection and folder on the website.',
      });
    }
    const tags = Array.isArray(body.tags)
      ? await canonicalTags(body.tags.filter((tag): tag is string => typeof tag === 'string'))
      : undefined;
    const updated = await updateDraft(draft.id, (current) => {
      if (typeof body.title === 'string') current.title = body.title.slice(0, 100);
      if (typeof body.description === 'string') current.description = body.description.slice(0, 1000);
      if (tags) current.tags = tags;
      if (typeof body.notes === 'string') current.notes = body.notes.slice(0, 1000);
      if (body.collection !== undefined) current.collection = body.collection;
      if (body.folder !== undefined) {
        current.folder = body.folder;
        resetFolderProgress(current);
      }
      if (typeof body.previewPhotoId === 'string' && current.photos.some((p) => p.id === body.previewPhotoId)) {
        current.previewPhotoId = body.previewPhotoId;
      }
      if (typeof body.model === 'string' && config.models.includes(body.model)) current.model = body.model;
    });
    res.json(updated);
  })
);

app.delete(
  '/api/drafts/:id',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft) return;
    stopTurn(draft.id);
    await removeDraft(draft);
    res.status(204).end();
  })
);

// --- Photos --------------------------------------------------------------

app.post(
  '/api/drafts/:id/photos',
  upload.array('photos'),
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft || !isEditable(draft, res)) return;
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) return res.status(400).json({ error: 'No photo received.' });
    await ensureSpaceFor(files.reduce((sum, file) => sum + file.size, 0));

    const added: { id: string; name: string; width: number; height: number }[] = [];
    for (const file of files) {
      const photo = await ingestPhoto(file.buffer);
      const id = randomUUID();
      await writeFile(photoFile(draft.id, id), photo.data);
      added.push({ id, name: file.originalname, width: photo.width, height: photo.height });
    }
    const updated = await updateDraft(draft.id, (current) => {
      for (const photo of added) {
        current.photos.push({
          id: photo.id,
          label: nextPhotoLabel(current),
          originalName: photo.name,
          width: photo.width,
          height: photo.height,
          rotation: 0,
          crop: null,
          excluded: false,
          addedAt: Date.now(),
          seenByAi: false,
        });
      }
      current.previewPhotoId ??= current.photos[0]?.id ?? null;
    });
    res.status(201).json(updated);
  })
);

app.patch(
  '/api/drafts/:id/photos/:photoId',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft || !isEditable(draft, res)) return;
    const body = req.body as { rotation?: number; crop?: unknown; excluded?: boolean };
    const updated = await updateDraft(draft.id, (current) => {
      const photo = current.photos.find((entry) => entry.id === req.params.photoId);
      if (!photo) throw new Error('Photo not found.');
      if (body.rotation !== undefined && [0, 90, 180, 270].includes(body.rotation)) {
        if (body.rotation !== photo.rotation && body.crop === undefined) photo.crop = null;
        photo.rotation = body.rotation as Rotation;
      }
      if (body.crop !== undefined) photo.crop = normalizeCrop(body.crop as never);
      if (typeof body.excluded === 'boolean') photo.excluded = body.excluded;
    });
    res.json(updated);
  })
);

app.delete(
  '/api/drafts/:id/photos/:photoId',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft || !isEditable(draft, res)) return;
    const photoId = String(req.params.photoId);
    const updated = await updateDraft(draft.id, (current) => {
      current.photos = current.photos.filter((photo) => photo.id !== photoId);
      if (current.previewPhotoId === photoId) current.previewPhotoId = current.photos[0]?.id ?? null;
    });
    await rm(photoFile(draft.id, photoId), { force: true });
    res.json(updated);
  })
);

app.get(
  '/api/drafts/:id/photos/:photoId',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft) return;
    const photo = draft.photos.find((entry) => entry.id === req.params.photoId);
    if (!photo) return res.status(404).end();
    const variant = String(req.query.variant ?? 'edited');
    const original = await readFile(photoFile(draft.id, photo.id));
    const rendered = await renderPhoto(
      original,
      { rotation: photo.rotation, crop: variant === 'edited' || variant === 'thumb' ? photo.crop : null },
      { maxSize: variant === 'thumb' ? 400 : 1600, quality: 82 }
    );
    res.setHeader('Content-Type', rendered.mimeType);
    res.setHeader('Cache-Control', 'no-cache');
    res.send(rendered.data);
  })
);

// --- Chat and accept -----------------------------------------------------

app.post(
  '/api/drafts/:id/messages',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft || !isChattable(draft, res)) return;
    if (isRunning(draft.id)) return res.status(409).json({ error: 'The assistant is still answering.' });
    const text = String(req.body?.text ?? '').slice(0, 4000);
    const unseen = draft.photos.filter((photo) => !photo.seenByAi).map((photo) => photo.id);
    await addMessage(draft.id, { role: 'user', text, photoIds: unseen });
    void runTurn(draft.id, text);
    res.status(202).json({ ok: true });
  })
);

// Photos of a saved item in its Drive folder (preview first).
app.get(
  '/api/drafts/:id/drive-photos',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft) return;
    if (!draft.accept.folderId) return res.json([]);
    res.json(await folderPhotos(draft.accept.folderId, draft.accept.previewId));
  })
);

app.post(
  '/api/drafts/:id/save-changes',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft) return;
    if (isRunning(draft.id)) return res.status(409).json({ error: 'Wait for the assistant to finish.' });
    try {
      res.json(await saveChanges(draft.id));
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

app.post(
  '/api/drafts/:id/stop',
  route(async (req, res) => {
    stopTurn(String(req.params.id));
    res.json({ ok: true });
  })
);

app.post(
  '/api/drafts/:id/accept',
  route(async (req, res) => {
    const draft = await loadDraft(req, res);
    if (!draft) return;
    if (isRunning(draft.id)) return res.status(409).json({ error: 'Wait for the assistant to finish.' });
    const problems = validateForAccept(draft);
    if (problems.length) return res.status(400).json({ error: `Can't save: ${problems.join(', ')}.` });
    try {
      res.json(await acceptDraft(draft.id));
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

// --- Live updates (Server-Sent Events) -----------------------------------

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  res.write('retry: 3000\n\n');
  const onDraft = (draft: Draft) => send('draft', draft);
  const onDeleted = (id: string) => send('deleted', { id });
  events.on('draft', onDraft);
  events.on('deleted', onDeleted);
  // A real event (not a comment), so the page can tell a dead stream from a quiet one.
  const ping = setInterval(() => send('ping', {}), 15000);
  req.on('close', () => {
    clearInterval(ping);
    events.off('draft', onDraft);
    events.off('deleted', onDeleted);
  });
});

// --- UI ------------------------------------------------------------------

if (existsSync(config.uiDir)) {
  app.use(express.static(config.uiDir, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(config.uiDir, 'index.html'));
  });
}

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return;
  if (error instanceof StorageFullError) {
    res.status(507).json({ error: error.message });
    return;
  }
  console.error('[http]', error);
  res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
});

await resetBusyDrafts();
startHousekeeping();
app.listen(config.port, () => {
  const missing = missingSetup();
  console.log(
    `retrocollections-ai ${config.version} (${config.commit}) env=${config.appEnv} on :${config.port}` +
      (missing.length ? ` — missing setup: ${missing.join(', ')}` : '')
  );
});
