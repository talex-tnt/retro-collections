/**
 * POST { returnUrl } (Firebase ID token required) → { url }
 * Starts the one-time Google consent that gives the backend a Drive refresh
 * token. The browser navigates to `url`; Google then calls
 * /api/drive-oauth-callback, which sends the user back to `returnUrl`.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';

import { createOAuthState } from '../lib/driveTokenStore';
import { HttpError, requireEnabledUser } from '../lib/firebaseAdmin';
import { buildAuthUrl } from '../lib/googleOAuth';
import { applyCors, getAllowedOrigins, getPublicBaseUrl } from '../lib/http';

/**
 * Home-network addresses, e.g. retrocollections-ai on the Raspberry Pi
 * (http://192.168.178.43:5057). Reachable only from the user's own network,
 * so returning there is not an open redirect to the internet.
 */
const isPrivateNetworkUrl = (url: URL) => {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname;
  if (host.endsWith('.local')) return true;
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = parts;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
};

/** Only send users back to the site itself or a home-network app (no open redirect). */
const safeReturnUrl = (value: unknown) => {
  const origins = getAllowedOrigins();
  if (typeof value === 'string') {
    try {
      const url = new URL(value);
      if (origins.includes(url.origin) || isPrivateNetworkUrl(url)) {
        return url.toString();
      }
    } catch {
      // fall through
    }
  }
  return origins[0] ? `${origins[0]}/` : null;
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applyCors(req, res, ['POST'])) return;
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const user = await requireEnabledUser(req);
    const returnUrl = safeReturnUrl(req.body?.returnUrl);
    if (!returnUrl) {
      return res.status(500).json({ error: 'ALLOWED_ORIGINS is not set.' });
    }

    const state = await createOAuthState(user.uid, returnUrl);
    const url = buildAuthUrl({
      baseUrl: getPublicBaseUrl(req),
      state,
      loginHint: user.email,
    });
    return res.status(200).json({ url });
  } catch (error) {
    if (error instanceof HttpError) {
      return res
        .status(error.status)
        .json({ error: error.message, code: error.code });
    }
    console.error('drive-oauth-start failed:', error);
    return res.status(500).json({ error: 'Could not start Google sign-in.' });
  }
}
