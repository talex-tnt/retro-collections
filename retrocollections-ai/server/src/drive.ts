import { config } from './config.js';
import { getIdToken } from './firebase.js';

/*
 * Google Drive access. The access token comes from the website's backend
 * (/api/drive-token), which keeps the refresh token stored when the user
 * pressed "Connect Google Drive" on the site. So the Pi holds no Google
 * credentials of its own.
 */

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string
  ) {
    super(message);
    this.name = 'DriveError';
  }
}

let token: { value: string; expiresAt: number } | null = null;

const getAccessToken = async (force = false) => {
  if (!force && token && token.expiresAt - Date.now() > 2 * 60 * 1000) return token.value;
  const response = await fetch(`${config.backendUrl}/drive-token`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await getIdToken()}` },
  });
  const body = (await response.json().catch(() => ({}))) as {
    accessToken?: string;
    expiresIn?: number;
    code?: string;
    error?: string;
  };
  if (!response.ok || !body.accessToken) {
    if (body.code === 'DRIVE_NOT_CONNECTED') {
      throw new DriveError(
        'Google Drive is not connected or Google revoked the access. Press "Reconnect Google Drive" at the top of the page (or on the website: user menu → "Connect Google Drive").',
        response.status,
        body.code
      );
    }
    throw new DriveError(
      `Could not get a Drive token: ${body.error ?? response.statusText}`,
      response.status,
      body.code
    );
  }
  token = { value: body.accessToken, expiresAt: Date.now() + (body.expiresIn ?? 3600) * 1000 };
  return token.value;
};

const driveFetch = async (url: string, init: RequestInit = {}, retried = false): Promise<Response> => {
  const response = await fetch(url, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${await getAccessToken(retried)}` },
  });
  if (response.status === 401 && !retried) return driveFetch(url, init, true);
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
    } catch {
      // keep the raw text
    }
    throw new DriveError(`Drive ${response.status}: ${message}`, response.status);
  }
  return response;
};

export interface DriveEntry {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
}

const escapeQuery = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export const listChildren = async (folderId: string, foldersOnly = true) => {
  const entries: DriveEntry[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      q: `'${escapeQuery(folderId)}' in parents and trashed = false${
        foldersOnly ? ` and mimeType = '${FOLDER_MIME}'` : ''
      }`,
      fields: 'nextPageToken, files(id, name, mimeType)',
      orderBy: 'name',
      pageSize: '1000',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const body = (await (await driveFetch(`${DRIVE_API}/files?${params}`)).json()) as {
      files: DriveEntry[];
      nextPageToken?: string;
    };
    entries.push(...body.files);
    pageToken = body.nextPageToken;
  } while (pageToken);
  return entries;
};

const metaCache = new Map<string, DriveEntry>();

export const getEntry = async (id: string) => {
  const hit = metaCache.get(id);
  if (hit) return hit;
  const params = new URLSearchParams({ fields: 'id, name, mimeType, parents' });
  const entry = (await (
    await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(id)}?${params}`)
  ).json()) as DriveEntry;
  metaCache.set(id, entry);
  return entry;
};

/** "Games / Sony / Playstation 2", walking up the parents (cached). */
export const folderPath = async (id: string, maxDepth = 8) => {
  const names: string[] = [];
  let current: string | undefined = id;
  for (let depth = 0; current && depth < maxDepth; depth += 1) {
    if (current === config.driveRootFolderId) break;
    const entry = await getEntry(current);
    if (!entry.parents?.length) break; // reached My Drive
    names.unshift(entry.name);
    current = entry.parents[0];
  }
  return names.join(' / ');
};

export const createFolder = async (name: string, parentId: string, id?: string) => {
  const response = await driveFetch(`${DRIVE_API}/files?fields=id,name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId], ...(id ? { id } : {}) }),
  });
  return (await response.json()) as { id: string; name: string };
};

/** Reserves file ids, so a retried upload can't create duplicates. */
export const generateIds = async (count: number) => {
  const params = new URLSearchParams({ count: String(count), space: 'drive', type: 'files' });
  const body = (await (await driveFetch(`${DRIVE_API}/files/generateIds?${params}`)).json()) as {
    ids: string[];
  };
  return body.ids;
};

export const fileExists = async (id: string) => {
  try {
    const params = new URLSearchParams({ fields: 'id, trashed' });
    const body = (await (
      await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(id)}?${params}`)
    ).json()) as { trashed?: boolean };
    return !body.trashed;
  } catch (error) {
    if (error instanceof DriveError && error.status === 404) return false;
    throw error;
  }
};

export const uploadFile = async ({
  id,
  parentId,
  name,
  mimeType,
  data,
}: {
  id?: string;
  parentId: string;
  name: string;
  mimeType: string;
  data: Buffer;
}) => {
  const boundary = `rcai-${Date.now().toString(36)}`;
  const metadata = JSON.stringify({ name, parents: [parentId], ...(id ? { id } : {}) });
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
    ),
    data,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const response = await driveFetch(`${UPLOAD_API}/files?uploadType=multipart&fields=id,name,mimeType`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return (await response.json()) as { id: string; name: string; mimeType: string };
};

/** GET on the Drive API (path relative to /drive/v3), as JSON. */
export const driveFetchJson = async <T>(apiPath: string) => (await (await driveFetch(`${DRIVE_API}${apiPath}`)).json()) as T;

/** Downloads a file's content (read-only). */
export const downloadFile = async (id: string) => {
  const response = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(id)}?alt=media`);
  return Buffer.from(await response.arrayBuffer());
};

/** Whether the backend has a Drive connection for the user (for /health). */
export const driveStatus = async () => {
  const response = await fetch(`${config.backendUrl}/drive-token`, {
    headers: { Authorization: `Bearer ${await getIdToken()}` },
  });
  return (await response.json()) as { connected: boolean; googleEmail?: string | null };
};

/**
 * Starts the Google consent that stores a new Drive refresh token for the
 * user (same flow as the website's "Connect Google Drive"). Google sends the
 * browser back to `returnUrl` with ?driveAuth=connected|error.
 */
export const startDriveConnect = async (returnUrl: string) => {
  const response = await fetch(`${config.backendUrl}/drive-oauth-start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await getIdToken()}` },
    body: JSON.stringify({ returnUrl }),
  });
  const body = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!response.ok || !body.url) throw new DriveError(body.error ?? 'Could not start Google sign-in.', response.status);
  token = null;
  return body.url;
};
