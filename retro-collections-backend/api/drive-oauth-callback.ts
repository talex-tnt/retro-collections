/**
 * GET, called by Google after the consent screen (?code&state or ?error&state).
 * Exchanges the code, stores the encrypted refresh token and redirects back
 * to the site with ?driveAuth=connected or ?driveAuth=error&driveAuthError=…
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';

import {
  consumeOAuthState,
  saveDriveConnection,
} from '../lib/driveTokenStore';
import {
  DRIVE_FILE_SCOPE,
  emailFromIdToken,
  exchangeCode,
  hasScope,
} from '../lib/googleOAuth';
import { getAllowedOrigins, getPublicBaseUrl } from '../lib/http';

const backTo = (returnUrl: string, params: Record<string, string>) => {
  const url = new URL(returnUrl);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const fallback = `${getAllowedOrigins()[0] ?? ''}/`;
  const query = (name: string) =>
    typeof req.query[name] === 'string' ? (req.query[name] as string) : '';

  const pending = await consumeOAuthState(query('state')).catch((error) => {
    console.error('drive-oauth-callback state lookup failed:', error);
    return null;
  });
  if (!pending) {
    return res.redirect(
      302,
      backTo(fallback, { driveAuth: 'error', driveAuthError: 'expired' })
    );
  }

  const fail = (reason: string) =>
    res.redirect(
      302,
      backTo(pending.returnUrl, { driveAuth: 'error', driveAuthError: reason })
    );

  // The user pressed "Cancel" on Google's screen, or Google refused.
  if (query('error')) return fail(query('error'));
  if (!query('code')) return fail('missing_code');

  try {
    const tokens = await exchangeCode(getPublicBaseUrl(req), query('code'));
    if (!tokens.refresh_token) return fail('no_refresh_token');
    // Google lets users untick Drive access on the consent screen.
    if (!hasScope(tokens.scope, DRIVE_FILE_SCOPE)) {
      return fail('drive_not_granted');
    }

    await saveDriveConnection(pending.uid, {
      refreshToken: tokens.refresh_token,
      scope: tokens.scope,
      googleEmail: emailFromIdToken(tokens.id_token),
    });
    return res.redirect(
      302,
      backTo(pending.returnUrl, { driveAuth: 'connected' })
    );
  } catch (error) {
    console.error('drive-oauth-callback failed:', error);
    return fail('exchange_failed');
  }
}
