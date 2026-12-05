import type { VercelRequest } from '@vercel/node';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const getAdminApp = (): App => {
  const appName = process.env.VERCEL_ENV || 'default-app';
  const existing = getApps().find((app) => app.name === appName);
  if (existing) return existing;

  return initializeApp(
    {
      credential: cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      }),
    },
    appName
  );
};

export const getAdminDb = () => getFirestore(getAdminApp());

/** Verifies the Firebase ID token and requires an enabled (or admin) user. */
export const requireEnabledUser = async (
  req: VercelRequest
): Promise<DecodedIdToken> => {
  const header = req.headers['authorization'];
  if (!header?.startsWith('Bearer ')) {
    throw new HttpError(401, 'UNAUTHENTICATED', 'Missing Authorization token.');
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await getAuth(getAdminApp()).verifyIdToken(
      header.slice('Bearer '.length)
    );
  } catch {
    throw new HttpError(401, 'UNAUTHENTICATED', 'Invalid or expired token.');
  }

  if (decoded.admin !== true && decoded.enabled !== true) {
    throw new HttpError(403, 'FORBIDDEN', 'This account is not enabled.');
  }
  return decoded;
};
