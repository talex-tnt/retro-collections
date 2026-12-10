import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { deleteSession } from '@anthropic-ai/claude-agent-sdk';

import { isRunning } from './agent.js';
import { config } from './config.js';
import { deleteDraft, listDrafts, type Draft } from './drafts.js';

/*
 * Keeps DATA_DIR small:
 * - saved drafts (photos already on Drive) are removed after ACCEPTED_KEEP_DAYS;
 * - drafts nobody touched for DRAFT_KEEP_DAYS are removed;
 * - Claude transcripts of removed drafts, and Claude Code logs/backups, go too;
 * - DATA_MAX_MB caps the folder: past 90% the oldest saved drafts are removed
 *   early, and new photos are refused while it's full.
 */

const DAY = 24 * 60 * 60 * 1000;
const agentDir = () => path.join(config.dataDir, 'agent');
const claudeHome = () => path.join(config.dataDir, 'home');
const transcriptsDir = () => path.join(claudeHome(), '.claude', 'projects', '-data-agent');

export class StorageFullError extends Error {
  constructor(usedMb: number) {
    super(
      `Out of space: retrocollections-ai uses ${usedMb} MB of ${config.dataMaxMb} MB. ` +
        'Save or delete some drafts, then try again.'
    );
    this.name = 'StorageFullError';
  }
}

const sizeOf = async (target: string): Promise<number> => {
  try {
    const info = await stat(target);
    if (!info.isDirectory()) return info.size;
    const entries = await readdir(target);
    const sizes = await Promise.all(entries.map((entry) => sizeOf(path.join(target, entry))));
    return sizes.reduce((sum, size) => sum + size, 0);
  } catch {
    return 0;
  }
};

let usage = { bytes: 0, measuredAt: 0 };

export const measureUsage = async () => {
  usage = { bytes: await sizeOf(config.dataDir), measuredAt: Date.now() };
  return usage.bytes;
};

const toMb = (bytes: number) => Math.round(bytes / (1024 * 1024));

export const storageStatus = async () => {
  if (Date.now() - usage.measuredAt > 60 * 1000) await measureUsage();
  return { usedMb: toMb(usage.bytes), maxMb: config.dataMaxMb };
};

/** Throws if adding `incomingBytes` would go past DATA_MAX_MB. */
export const ensureSpaceFor = async (incomingBytes: number) => {
  let used = await measureUsage();
  const max = config.dataMaxMb * 1024 * 1024;
  if (used + incomingBytes <= max) return;
  await freeSpace(max - incomingBytes);
  used = await measureUsage();
  if (used + incomingBytes > max) throw new StorageFullError(toMb(used));
};

const removeTranscript = async (sessionId: string) => {
  try {
    await deleteSession(sessionId, { dir: agentDir() });
  } catch {
    // already gone, or never written
  }
  await rm(path.join(transcriptsDir(), `${sessionId}.jsonl`), { force: true });
  await rm(path.join(transcriptsDir(), sessionId), { recursive: true, force: true });
};

/** Removes a draft, its photos and its Claude transcript. */
export const removeDraft = async (draft: Draft) => {
  await deleteDraft(draft.id);
  if (draft.sessionId) await removeTranscript(draft.sessionId);
};

// Counted from the last change: a saved draft still used to fix the item stays.
const acceptedAt = (draft: Draft) => Math.max(draft.accept.completedAt ?? 0, draft.updatedAt);

/** Removes saved drafts, oldest first, until DATA_DIR is under `targetBytes`. */
const freeSpace = async (targetBytes: number) => {
  // The thumbnail cache goes first: it can always be rebuilt.
  await rm(path.join(config.dataDir, 'cache'), { recursive: true, force: true });
  const saved = (await listDrafts())
    .filter((draft) => draft.status === 'accepted')
    .sort((a, b) => acceptedAt(a) - acceptedAt(b));
  for (const draft of saved) {
    if ((await measureUsage()) <= targetBytes) return;
    console.log(`[housekeeping] space: removing saved draft ${draft.id} (${draft.title})`);
    await removeDraft(draft);
  }
};

/** Deletes files under `dir` (recursively) older than `maxAgeMs`. */
const pruneOlderThan = async (dir: string, maxAgeMs: number) => {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await pruneOlderThan(target, maxAgeMs);
      continue;
    }
    const info = await stat(target).catch(() => null);
    if (info && Date.now() - info.mtimeMs > maxAgeMs) await rm(target, { force: true });
  }
};

export const runHousekeeping = async () => {
  const now = Date.now();
  const drafts = await listDrafts();
  let removed = 0;

  for (const draft of drafts) {
    if (draft.busy || isRunning(draft.id) || draft.status === 'accepting') continue;
    // Drafts are created as soon as you start one; empty ones go after a day.
    const empty = draft.photos.length === 0 && draft.messages.length === 0 && !draft.title;
    const expired =
      draft.status === 'accepted'
        ? now - acceptedAt(draft) > config.acceptedKeepDays * DAY
        : now - draft.updatedAt > (empty ? 1 : config.draftKeepDays) * DAY;
    if (expired) {
      await removeDraft(draft);
      removed += 1;
    }
  }

  // Transcripts whose draft no longer exists (e.g. deleted by hand).
  const liveSessions = new Set((await listDrafts()).map((draft) => draft.sessionId).filter(Boolean));
  try {
    for (const entry of await readdir(transcriptsDir())) {
      const sessionId = entry.replace(/\.jsonl$/, '');
      if (liveSessions.has(sessionId)) continue;
      const info = await stat(path.join(transcriptsDir(), entry)).catch(() => null);
      if (info && now - info.mtimeMs > DAY) await removeTranscript(sessionId);
    }
  } catch {
    // no transcripts yet
  }

  // Thumbnails of Drive photos not shown for a month.
  await pruneOlderThan(path.join(config.dataDir, 'cache'), 30 * DAY);

  // Claude Code's own logs, caches and config backups.
  await pruneOlderThan(path.join(claudeHome(), '.cache'), 7 * DAY);
  await pruneOlderThan(path.join(claudeHome(), '.claude', 'backups'), 7 * DAY);
  await pruneOlderThan(path.join(claudeHome(), '.claude', 'debug'), 7 * DAY);

  const max = config.dataMaxMb * 1024 * 1024;
  if ((await measureUsage()) > max * 0.9) await freeSpace(max * 0.8);

  const { usedMb } = await storageStatus();
  console.log(`[housekeeping] removed ${removed} expired draft(s); data uses ${usedMb}/${config.dataMaxMb} MB`);
};

export const startHousekeeping = () => {
  const run = () => runHousekeeping().catch((error) => console.error('[housekeeping]', error));
  void run();
  setInterval(run, 6 * 60 * 60 * 1000).unref();
};
