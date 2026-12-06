import { readFileSync } from 'node:fs';

import { cert, initializeApp as initAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  inMemoryPersistence,
  setPersistence,
  signInWithCustomToken,
  type User,
} from 'firebase/auth';
import { doc, getDoc, getFirestore } from 'firebase/firestore';

import { config } from './config.js';

/*
 * The service account is used for one thing only: minting a custom token for
 * the configured user. Every Firestore read and write then goes through the
 * client SDK signed in as that user, so the security rules apply exactly as
 * they do on the website.
 */

let adminApp: ReturnType<typeof initAdminApp> | null = null;
const getAdminApp = () => {
  if (!adminApp) {
    const serviceAccount = JSON.parse(readFileSync(config.serviceAccountFile, 'utf8'));
    adminApp = initAdminApp({ credential: cert(serviceAccount) }, 'admin');
  }
  return adminApp;
};

const app = initializeApp(config.firebaseWeb);
const auth = getAuth(app);
export const db = getFirestore(app);

let signInPromise: Promise<User> | null = null;

/** Signs in as the configured user once; the SDK refreshes the token itself. */
export const ensureSignedIn = async (): Promise<User> => {
  if (auth.currentUser?.uid === config.userUid) return auth.currentUser;
  if (!signInPromise) {
    signInPromise = (async () => {
      await setPersistence(auth, inMemoryPersistence);
      const token = await getAdminAuth(getAdminApp()).createCustomToken(config.userUid);
      const { user } = await signInWithCustomToken(auth, token);
      return user;
    })().finally(() => {
      signInPromise = null;
    });
  }
  return signInPromise;
};

export const getIdToken = async () => (await ensureSignedIn()).getIdToken();

/** Profile of the signed-in user, for the header. */
export const getSignedInUser = async () => {
  const user = await ensureSignedIn();
  const claims = (await user.getIdTokenResult()).claims;
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    enabled: claims.enabled === true || claims.admin === true,
  };
};

let dataFolderPromise: Promise<string> | null = null;

/** Same lookup as the web app's runtimeConfig.ts. */
const getDataFolder = () => {
  if (!dataFolderPromise) {
    dataFolderPromise = (async () => {
      await ensureSignedIn();
      try {
        const snapshot = await getDoc(doc(db, 'main/config/public/runtime'));
        const value = snapshot.data()?.dataFolder;
        return typeof value === 'string' && value.trim() ? value : 'default';
      } catch {
        return 'default';
      }
    })();
  }
  return dataFolderPromise;
};

export type Visibility = 'public' | 'private';

/** Path of a per-user resource, e.g. userPath('public', 'tags'). */
export const userPath = async (
  visibility: Visibility,
  ...segments: string[]
) =>
  [
    'main/data',
    await getDataFolder(),
    visibility,
    'users',
    config.userUid,
    ...segments,
  ].join('/');
