/**
 * Drive access through the backend, which keeps a refresh token for the user
 * (connected once from the user menu). When it is connected, the site gets
 * Drive access tokens without any Google popup. When it isn't, callers fall
 * back to the popup sign-in in googleDriveAuth / googleDriveAuthWrite.
 */
import { useSyncExternalStore } from 'react';
import { getAuth } from 'firebase/auth';

// Already ends with /api (e.g. https://retro-collections-dev.vercel.app/api).
const baseUrl = import.meta.env.VITE_RETRO_COLLECTIONS_BASEURL?.replace(
  /\/$/,
  ''
);
const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
// Ask for a new token a bit before Google's one expires.
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

export interface DriveConnectionStatus {
  connected: boolean;
  googleEmail: string | null;
  connectedAt: string | null;
}

export interface ServerDriveToken {
  accessToken: string;
  expiresAt: number;
  canWrite: boolean;
}

type ConnectionState =
  | { status: 'unknown' }
  | { status: 'loading' }
  | ({ status: 'ready' } & DriveConnectionStatus)
  | { status: 'error'; message: string };

let connection: ConnectionState = { status: 'unknown' };
let cachedToken: ServerDriveToken | null = null;
let pendingToken: Promise<ServerDriveToken | null> | null = null;
const listeners = new Set<() => void>();

const setConnection = (next: ConnectionState) => {
  connection = next;
  listeners.forEach((listener) => listener());
};

class DriveServerError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const callBackend = async <T>(
  path: string,
  init: RequestInit = {}
): Promise<T> => {
  if (!baseUrl) throw new Error('VITE_RETRO_COLLECTIONS_BASEURL is not set.');
  const user = getAuth().currentUser;
  if (!user) throw new DriveServerError('Not signed in.', 401);

  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${await user.getIdToken()}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const body = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    code?: string;
  };
  if (!response.ok) {
    throw new DriveServerError(
      body.error || `Request failed (${response.status})`,
      response.status,
      body.code
    );
  }
  return body;
};

const markDisconnected = () => {
  cachedToken = null;
  setConnection({
    status: 'ready',
    connected: false,
    googleEmail: null,
    connectedAt: null,
  });
};

export const refreshDriveConnectionStatus = async () => {
  setConnection({ status: 'loading' });
  try {
    const status = await callBackend<DriveConnectionStatus>('/drive-token');
    setConnection({ status: 'ready', ...status });
  } catch (error) {
    setConnection({
      status: 'error',
      message: (error as Error).message || 'Could not reach the server.',
    });
  }
};

/**
 * A Drive access token from the backend, or null when Drive isn't connected
 * there (or the backend can't be reached): the caller then uses the popup.
 * `force` skips the cached token, e.g. after Google answered 401.
 */
export const getServerDriveToken = async ({
  force = false,
}: { force?: boolean } = {}): Promise<ServerDriveToken | null> => {
  if (!serverDriveMayBeConnected()) return null;
  if (!force && cachedToken && cachedToken.expiresAt > Date.now()) {
    return cachedToken;
  }
  if (!getAuth().currentUser) return null;

  pendingToken ??= callBackend<{
    accessToken: string;
    expiresIn: number;
    scope: string;
  }>('/drive-token', { method: 'POST', body: '{}' })
    .then((data) => {
      cachedToken = {
        accessToken: data.accessToken,
        expiresAt: Date.now() + data.expiresIn * 1000 - EXPIRY_MARGIN_MS,
        canWrite: data.scope.split(' ').includes(DRIVE_FILE_SCOPE),
      };
      if (connection.status !== 'ready' || !connection.connected) {
        void refreshDriveConnectionStatus();
      }
      return cachedToken;
    })
    .catch((error) => {
      if (error instanceof DriveServerError && error.status === 409) {
        markDisconnected();
      }
      return null;
    })
    .finally(() => {
      pendingToken = null;
    });

  return pendingToken;
};

/**
 * False when the backend said Drive isn't connected, or couldn't be reached.
 * Checked synchronously so a click can still open the Google popup right
 * away (browsers block popups opened after a network round trip).
 */
export function serverDriveMayBeConnected() {
  if (connection.status === 'ready') return connection.connected;
  return connection.status !== 'error';
}

/** Forget everything about the previous user (sign-out). */
export const resetDriveServerAuth = () => {
  cachedToken = null;
  pendingToken = null;
  setConnection({ status: 'unknown' });
};

/** Sends the browser to Google's consent screen; it comes back to this page. */
export const connectDrivePermanently = async () => {
  const returnUrl = new URL(window.location.href);
  returnUrl.searchParams.delete('driveAuth');
  returnUrl.searchParams.delete('driveAuthError');
  const { url } = await callBackend<{ url: string }>('/drive-oauth-start', {
    method: 'POST',
    body: JSON.stringify({ returnUrl: returnUrl.toString() }),
  });
  window.location.assign(url);
};

export const disconnectDrive = async () => {
  await callBackend('/drive-token', { method: 'DELETE' });
  markDisconnected();
};

const OAUTH_ERRORS: Record<string, string> = {
  access_denied: 'Google access was cancelled.',
  drive_not_granted:
    'Drive access was not granted. Try again and allow access to Google Drive.',
  expired: 'The sign-in took too long. Try again.',
  no_refresh_token: 'Google did not return a permanent token. Try again.',
};

/**
 * Reads ?driveAuth=… set by the backend after the consent screen, removes it
 * from the address bar and returns a message to show (or null).
 */
export const consumeDriveAuthResult = () => {
  const url = new URL(window.location.href);
  const result = url.searchParams.get('driveAuth');
  if (!result) return null;

  const reason = url.searchParams.get('driveAuthError') ?? '';
  url.searchParams.delete('driveAuth');
  url.searchParams.delete('driveAuthError');
  window.history.replaceState(window.history.state, '', url.toString());

  if (result === 'connected') {
    cachedToken = null;
    return { ok: true, message: 'Google Drive connected.' };
  }
  return {
    ok: false,
    message:
      OAUTH_ERRORS[reason] ?? `Google Drive connection failed (${reason}).`,
  };
};

export const useDriveConnection = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => connection
  );
