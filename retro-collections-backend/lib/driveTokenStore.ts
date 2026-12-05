/**
 * Google Drive refresh tokens, one per user, stored encrypted (AES-256-GCM)
 * under /serverSecrets. Firestore rules deny every client access to that path
 * (catch-all `allow read, write: if false`); only this backend reads it.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';

import { getAdminDb } from './firebaseAdmin';

const TOKENS = 'serverSecrets/drive/tokens';
const STATES = 'serverSecrets/drive/states';
const STATE_TTL_MS = 10 * 60 * 1000;

export interface StoredDriveConnection {
  refreshToken: string;
  scope: string;
  googleEmail: string | null;
  connectedAt: Date | null;
}

export interface EncryptedValue {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

// Plain Uint8Arrays: Node's Buffer typings clash with TypeScript 5.9's.
const bytes = (value: ArrayLike<number>) => new Uint8Array(value);
const fromBase64 = (value: string) => bytes(Buffer.from(value, 'base64'));
const toBase64 = (value: Uint8Array) => Buffer.from(value).toString('base64');
const concat = (parts: ArrayLike<number>[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(bytes(part), offset);
    offset += part.length;
  }
  return out;
};

const getKey = () => {
  const raw = process.env.DRIVE_TOKEN_ENCRYPTION_KEY;
  const key = raw ? fromBase64(raw) : null;
  if (!key || key.length !== 32) {
    throw new Error(
      'DRIVE_TOKEN_ENCRYPTION_KEY must be 32 random bytes, base64-encoded.'
    );
  }
  return key;
};

export const encryptSecret = (plain: string): EncryptedValue => {
  const iv = bytes(randomBytes(12));
  const cipher = createCipheriv('aes-256-gcm', getKey(), iv);
  const data = concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    v: 1,
    iv: toBase64(iv),
    tag: toBase64(bytes(cipher.getAuthTag())),
    data: toBase64(data),
  };
};

export const decryptSecret = (value: EncryptedValue) => {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    getKey(),
    fromBase64(value.iv)
  );
  decipher.setAuthTag(fromBase64(value.tag));
  const plain = concat([
    decipher.update(fromBase64(value.data)),
    decipher.final(),
  ]);
  return new TextDecoder().decode(plain);
};

export const saveDriveConnection = async (
  uid: string,
  connection: Omit<StoredDriveConnection, 'connectedAt'>
) => {
  await getAdminDb()
    .doc(`${TOKENS}/${uid}`)
    .set({
      refreshToken: encryptSecret(connection.refreshToken),
      scope: connection.scope,
      googleEmail: connection.googleEmail,
      connectedAt: FieldValue.serverTimestamp(),
    });
};

export const loadDriveConnection = async (
  uid: string
): Promise<StoredDriveConnection | null> => {
  const snapshot = await getAdminDb().doc(`${TOKENS}/${uid}`).get();
  if (!snapshot.exists) return null;
  const data = snapshot.data()!;
  return {
    refreshToken: decryptSecret(data.refreshToken as EncryptedValue),
    scope: data.scope ?? '',
    googleEmail: data.googleEmail ?? null,
    connectedAt: data.connectedAt?.toDate?.() ?? null,
  };
};

export const deleteDriveConnection = async (uid: string) => {
  await getAdminDb().doc(`${TOKENS}/${uid}`).delete();
};

/** One-time OAuth `state`: ties the Google callback to the user who started it. */
export const createOAuthState = async (uid: string, returnUrl: string) => {
  const db = getAdminDb();
  const state = randomBytes(32).toString('hex');
  await db
    .doc(`${STATES}/${state}`)
    .set({ uid, returnUrl, expiresAt: Date.now() + STATE_TTL_MS });
  await deleteExpiredStates().catch((error) =>
    console.warn('Could not delete expired OAuth states:', error)
  );
  return state;
};

/** Consent screens that were abandoned leave their state behind. */
const deleteExpiredStates = async () => {
  const db = getAdminDb();
  const expired = await db
    .collection(STATES)
    .where('expiresAt', '<', Date.now())
    .limit(50)
    .get();
  if (expired.empty) return;
  const batch = db.batch();
  expired.docs.forEach((doc) => batch.delete(doc.ref));
  await batch.commit();
};

/** Reads and deletes the state; null if unknown, already used or expired. */
export const consumeOAuthState = async (state: string) => {
  if (!/^[0-9a-f]{64}$/.test(state)) return null;
  const db = getAdminDb();
  const ref = db.doc(`${STATES}/${state}`);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) return null;
    transaction.delete(ref);
    const data = snapshot.data()!;
    if (typeof data.expiresAt !== 'number' || data.expiresAt < Date.now()) {
      return null;
    }
    return { uid: data.uid as string, returnUrl: data.returnUrl as string };
  });
};
