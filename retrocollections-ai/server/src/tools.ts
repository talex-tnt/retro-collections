import { readFile } from 'node:fs/promises';

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { openItemDraft } from './accept.js';
import { siteItemLink } from './links.js';
import { canonicalTags, findSimilarItems, listCollections, listTags } from './collection.js';
import { config } from './config.js';
import { downloadFile, folderPath, getEntry, listChildren, FOLDER_MIME } from './drive.js';
import {
  addMessage,
  getDraft,
  hasUnsavedChanges,
  photoFile,
  resetFolderProgress,
  updateDraft,
  type Draft,
  type DraftPhoto,
} from './drafts.js';
import { renderPhoto, rotatedSize, type Rotation } from './images.js';

/*
 * The only tools the assistant gets. They read the collection and Drive, and
 * change the draft. Nothing here writes to Drive or Firestore: saving happens
 * when the owner presses Accept in the UI.
 */

type ToolResult = {
  content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
  isError?: boolean;
};

const text = (value: unknown): ToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});
const fail = (message: string): ToolResult => ({ ...text(message), isError: true });

const run = async (task: () => Promise<ToolResult>) => {
  try {
    return await task();
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
};

/** Size of the uncropped photo as the AI sees it (rotated, scaled down). */
export const aiViewSize = (photo: DraftPhoto) => {
  const { width, height } = rotatedSize(photo.width, photo.height, photo.rotation);
  const scale = Math.min(1, config.aiImageMaxSize / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
};

/** The photo as the AI sees it, as an image block. */
export const photoForAi = async (draftId: string, photo: DraftPhoto, edited: boolean) => {
  const original = await readFile(photoFile(draftId, photo.id));
  const image = await renderPhoto(
    original,
    { rotation: photo.rotation, crop: edited ? photo.crop : null },
    { maxSize: config.aiImageMaxSize, quality: 85 }
  );
  return {
    image: { type: 'image' as const, data: image.data.toString('base64'), mimeType: image.mimeType },
    width: image.width,
    height: image.height,
  };
};

/** Compact draft state for the AI. */
export const describeDraft = (draft: Draft) => ({
  ...(draft.status === 'accepted'
    ? {
        savedInCollection: true,
        unsavedChanges: hasUnsavedChanges(draft),
        note: SAVED_ONLY_TEXT + ' Changes go live when the owner presses "Save changes".',
        websiteLink: siteItemLink(draft.accept.itemPath),
      }
    : {}),
  title: draft.title,
  description: draft.description,
  tags: draft.tags,
  collection: draft.collection,
  folder: draft.folder,
  previewPhoto: draft.photos.find((photo) => photo.id === draft.previewPhotoId)?.label ?? null,
  notes: draft.notes,
  photos: draft.photos.map((photo) => {
    const view = aiViewSize(photo);
    return {
      label: photo.label,
      viewSize: `${view.width}x${view.height}`,
      rotation: photo.rotation,
      crop: photo.crop
        ? {
            left: Math.round(photo.crop.x * view.width),
            top: Math.round(photo.crop.y * view.height),
            width: Math.round(photo.crop.width * view.width),
            height: Math.round(photo.crop.height * view.height),
          }
        : null,
      excluded: photo.excluded,
    };
  }),
});

const SAVED_ONLY_TEXT =
  'This item is already saved in the collection: from here only the title, description and tags can be changed. ' +
  'Photos, preview, collection and Drive folder are changed on the website.';

/** Throws for tools that can't change an item that is already saved. */
const assertNotSaved = async (draftId: string) => {
  const draft = await getDraft(draftId);
  if (draft && draft.status !== 'draft') throw new Error(SAVED_ONLY_TEXT);
};

const findPhoto = (draft: Draft, label: string) => {
  const photo = draft.photos.find((entry) => entry.label === label || entry.id === label);
  if (!photo) throw new Error(`No photo "${label}". Photos: ${draft.photos.map((p) => p.label).join(', ')}.`);
  return photo;
};

export const createDraftTools = (draftId: string, onActivity: (text: string) => void) =>
  createSdkMcpServer({
    name: 'retro',
    version: config.version,
    alwaysLoad: true,
    tools: [
      tool('get_draft', 'Current state of the draft.', {}, async () =>
        run(async () => {
          const draft = await getDraft(draftId);
          if (!draft) return fail('Draft not found.');
          return text(describeDraft(draft));
        })
      ),

      tool(
        'view_photo',
        'Shows a photo of the draft. edited=false: rotated but uncropped, the space crop coordinates refer to. edited=true: with the crop applied, as it will be uploaded.',
        { photo: z.string().describe('Photo label, e.g. "p1"'), edited: z.boolean().default(false) },
        async ({ photo: label, edited }) =>
          run(async () => {
            const draft = await getDraft(draftId);
            if (!draft) return fail('Draft not found.');
            const photo = findPhoto(draft, label);
            const view = await photoForAi(draftId, photo, edited);
            return {
              content: [
                { type: 'text', text: `${photo.label}${edited ? ' (edited)' : ''}: ${view.width}x${view.height}` },
                view.image,
              ],
            };
          })
      ),

      tool(
        'view_saved_photos',
        "For an item already saved in the collection: looks at its photos in its Drive folder (preview first). Use it when fixing a saved item that has no photos in the draft, e.g. to check region, language or completeness.",
        { max: z.number().int().min(1).max(6).optional().describe('How many photos (default 3).') },
        async (input) =>
          run(async () => {
            const draft = await getDraft(draftId);
            const folderId = draft?.accept.folderId;
            if (!draft || !folderId) return fail('This item has no Drive folder.');
            onActivity('Looking at the photos on Drive');
            const files = (await listChildren(folderId, false)).filter((file) => file.mimeType.startsWith('image/'));
            if (files.length === 0) return text('No photos in the Drive folder.');
            const isPreview = (id: string) => (id === draft.accept.previewId ? 1 : 0);
            files.sort((a, b) => isPreview(b.id) - isPreview(a.id));
            const content: ToolResult['content'] = [];
            for (const file of files.slice(0, input.max ?? 3)) {
              try {
                const rendered = await renderPhoto(
                  await downloadFile(file.id),
                  { rotation: 0, crop: null },
                  { maxSize: config.aiImageMaxSize, quality: 85 }
                );
                content.push({ type: 'text', text: `${file.name}${isPreview(file.id) ? ' (preview)' : ''}:` });
                content.push({ type: 'image', data: rendered.data.toString('base64'), mimeType: rendered.mimeType });
              } catch (error) {
                content.push({ type: 'text', text: `${file.name}: could not be read (${error instanceof Error ? error.message : error})` });
              }
            }
            content.push({ type: 'text', text: `${files.length} photo(s) in the folder: ${files.map((file) => file.name).join(', ')}` });
            return { content };
          })
      ),

      tool(
        'update_draft',
        'Sets text fields of the draft. Only the fields you pass change.',
        {
          title: z.string().max(100).optional(),
          description: z.string().max(1000).optional(),
          tags: z.array(z.string()).optional().describe('The full tag list (replaces the current one).'),
          notes: z.string().max(1000).optional().describe('Things the owner should check, e.g. a possible duplicate.'),
          previewPhoto: z.string().optional().describe('Label of the photo to use as preview.'),
        },
        async (input) =>
          run(async () => {
            const tags = input.tags !== undefined ? await canonicalTags(input.tags) : undefined;
            if (input.previewPhoto !== undefined) await assertNotSaved(draftId);
            const draft = await updateDraft(draftId, (current) => {
              if (input.title !== undefined) current.title = input.title.replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim();
              if (input.description !== undefined) current.description = input.description.trim();
              if (tags !== undefined) current.tags = tags;
              if (input.notes !== undefined) current.notes = input.notes.trim();
              if (input.previewPhoto !== undefined) current.previewPhotoId = findPhoto(current, input.previewPhoto).id;
            });
            onActivity('Draft updated');
            return text(describeDraft(draft));
          })
      ),

      tool(
        'edit_photo',
        'Rotates, crops or excludes a photo. Crop coordinates are pixels in the uncropped view of the photo (view_photo edited=false) at its current rotation; if you change the rotation, view the photo again before cropping. crop=null removes the crop.',
        {
          photo: z.string(),
          rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional().describe('Clockwise degrees from the original.'),
          crop: z
            .object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() })
            .nullable()
            .optional(),
          excluded: z.boolean().optional().describe('true: not uploaded.'),
        },
        async (input) =>
          run(async () => {
            await assertNotSaved(draftId);
            const draft = await updateDraft(draftId, (current) => {
              const photo = findPhoto(current, input.photo);
              if (input.rotation !== undefined && input.rotation !== photo.rotation) {
                photo.rotation = input.rotation as Rotation;
                if (input.crop === undefined) photo.crop = null;
              }
              if (input.crop !== undefined) {
                if (input.crop === null) {
                  photo.crop = null;
                } else {
                  const view = aiViewSize(photo);
                  photo.crop = {
                    x: input.crop.left / view.width,
                    y: input.crop.top / view.height,
                    width: input.crop.width / view.width,
                    height: input.crop.height / view.height,
                  };
                }
              }
              if (input.excluded !== undefined) photo.excluded = input.excluded;
            });
            onActivity(`Photo ${input.photo} edited`);
            return text(describeDraft(draft).photos.find((photo) => photo.label === input.photo));
          })
      ),

      tool('list_collections', "The owner's collections.", {}, async () =>
        run(async () =>
          text((await listCollections()).map(({ id, name, visibility }) => ({ id, name, visibility })))
        )
      ),

      tool(
        'set_collection',
        'Chooses the collection: an existing one by id, or a new one by name (created only when the owner accepts the draft).',
        {
          collectionId: z.string().optional(),
          newName: z.string().max(100).optional(),
          visibility: z.enum(['public', 'private']).default('public').describe('Only for a new collection.'),
        },
        async ({ collectionId, newName, visibility }) =>
          run(async () => {
            await assertNotSaved(draftId);
            let chosen: Draft['collection'];
            if (collectionId) {
              const found = (await listCollections()).find((entry) => entry.id === collectionId);
              if (!found) return fail(`No collection with id ${collectionId}.`);
              chosen = { id: found.id, name: found.name, visibility: found.visibility };
            } else if (newName?.trim()) {
              const existing = (await listCollections()).find(
                (entry) => entry.name.toLowerCase() === newName.trim().toLowerCase()
              );
              chosen = existing
                ? { id: existing.id, name: existing.name, visibility: existing.visibility }
                : { name: newName.trim(), visibility };
            } else {
              return fail('Pass collectionId or newName.');
            }
            await updateDraft(draftId, (current) => {
              current.collection = chosen;
            });
            onActivity(`Collection: ${chosen.name}${chosen.id ? '' : ' (new)'}`);
            return text(chosen);
          })
      ),

      tool('list_tags', "The owner's existing tags.", {}, async () => run(async () => text(await listTags()))),

      tool(
        'find_similar_items',
        "Searches the owner's items by name or tags (tolerates partial words, typos and abbreviations like \"re\" for Resident Evil). Shows each item's collection and the Drive folder that contains its photo folder, to learn where similar items go. Also use it when the owner asks to find an item.",
        { query: z.string().describe('e.g. "crash bandicoot ps1"'), withFolders: z.boolean().default(true) },
        async ({ query, withFolders }) =>
          run(async () => {
            onActivity(`Searching similar items: ${query}`);
            const [items, collections] = await Promise.all([findSimilarItems(query, 12), listCollections()]);
            const names = new Map(collections.map((entry) => [entry.id, entry.name]));
            const result = [];
            for (const [index, item] of items.entries()) {
              // itemId: for open_item.
              let parentFolder: { id: string; path: string } | undefined;
              if (withFolders && index < 8 && item.imageFolder?.id) {
                try {
                  const entry = await getEntry(item.imageFolder.id);
                  const parentId = entry.parents?.[0];
                  if (parentId) parentFolder = { id: parentId, path: await folderPath(parentId) };
                } catch {
                  // folder deleted or not readable: skip it
                }
              }
              result.push({
                itemId: item.id,
                websiteLink: siteItemLink(item.path),
                name: item.name,
                description: item.description,
                tags: item.tags,
                collection: item.collectionId ? names.get(item.collectionId) : undefined,
                parentFolder,
              });
            }
            return text(result.length ? result : 'No similar items.');
          })
      ),

      tool(
        'open_item',
        'Puts a button in the chat that opens an existing item (found with find_similar_items) in its own chat, where the owner can fix its title, description or tags. Use it when the owner asks to find, open or fix an item other than this draft.',
        { itemId: z.string().describe('itemId from find_similar_items') },
        async ({ itemId }) =>
          run(async () => {
            const draft = await getDraft(draftId);
            const opened = await openItemDraft({ id: itemId }, draft?.model ?? config.defaultModel);
            if (opened.id === draftId) return text('That is the item of this chat.');
            await addMessage(draftId, {
              role: 'activity',
              text: `Open "${opened.title}"`,
              link: { draftId: opened.id, label: opened.title, previewId: opened.accept.previewId },
            });
            return text(`A button to open "${opened.title}" is now in the chat.`);
          })
      ),

      tool(
        'browse_drive',
        'Lists the subfolders of a Drive folder (default: the top folder).',
        { folderId: z.string().optional() },
        async ({ folderId }) =>
          run(async () => {
            const id = folderId || config.driveRootFolderId;
            onActivity('Browsing the Drive folders');
            const [children, path] = await Promise.all([listChildren(id), id === 'root' ? '' : folderPath(id)]);
            return text({
              folder: { id, path: path || '(top)' },
              subfolders: children.map(({ id: childId, name }) => ({ id: childId, name })),
            });
          })
      ),

      tool(
        'set_folder',
        'Chooses where the photos go: a new item folder is created at accept time inside parentFolderId, or inside newFolders when given. Use newFolders only after the owner agreed in the chat to create them.',
        {
          parentFolderId: z.string().describe('An existing folder.'),
          newFolders: z
            .array(z.string().max(100))
            .max(3)
            .optional()
            .describe('Missing folders to create inside parentFolderId, outermost first, e.g. ["Playstation 5"]. Only with the owner\'s consent.'),
          folderName: z.string().max(100).optional().describe('Item folder name. Defaults to the title.'),
        },
        async ({ parentFolderId, newFolders, folderName }) =>
          run(async () => {
            await assertNotSaved(draftId);
            const entry = await getEntry(parentFolderId);
            if (entry.mimeType !== FOLDER_MIME) return fail(`${entry.name} is not a folder.`);
            const parentPath = await folderPath(parentFolderId);
            const clean = (newFolders ?? [])
              .map((name) => name.replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim())
              .filter(Boolean);
            const draft = await updateDraft(draftId, (current) => {
              current.folder = {
                parentId: parentFolderId,
                parentPath,
                ...(clean.length ? { newFolders: clean } : {}),
                name: (folderName ?? current.title).replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim(),
              };
              resetFolderProgress(current);
            });
            onActivity(`Folder: ${[parentPath, ...clean.map((name) => `${name} (new)`)].filter(Boolean).join(' / ')}`);
            return text(draft.folder);
          })
      ),
    ],
  });
