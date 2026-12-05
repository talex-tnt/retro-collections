/**
 * Drive access for the signed-in user (Firebase ID token required):
 *   GET    → { connected, googleEmail, connectedAt, scope }
 *   POST   → { accessToken, expiresIn, scope }, or 409 DRIVE_NOT_CONNECTED
 *   DELETE → revokes the grant at Google and forgets the refresh token
 * The refresh token never leaves the backend.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';

import {
  deleteDriveConnection,
  loadDriveConnection,
} from '../lib/driveTokenStore';
import { HttpError, requireEnabledUser } from '../lib/firebaseAdmin';
import {
  GoogleOAuthError,
  refreshAccessToken,
  revokeToken,
} from '../lib/googleOAuth';
import { applyCors } from '../lib/http';

const notConnected = (res: VercelResponse, reason: string) =>
  res.status(409).json({
    error: 'Google Drive is not connected.',
    code: 'DRIVE_NOT_CONNECTED',
    reason,
  });

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applyCors(req, res, ['GET', 'POST', 'DELETE'])) return;
  res.setHeader('Cache-Control', 'no-store');

  try {
    const user = await requireEnabledUser(req);
    const connection = await loadDriveConnection(user.uid);

    if (req.method === 'GET') {
      return res.status(200).json({
        connected: Boolean(connection),
        googleEmail: connection?.googleEmail ?? null,
        connectedAt: connection?.connectedAt?.toISOString() ?? null,
        scope: connection?.scope ?? null,
      });
    }

    if (req.method === 'DELETE') {
      if (connection) {
        await revokeToken(connection.refreshToken);
        await deleteDriveConnection(user.uid);
      }
      return res.status(200).json({ connected: false });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }
    if (!connection) return notConnected(res, 'never_connected');

    try {
      const tokens = await refreshAccessToken(connection.refreshToken);
      return res.status(200).json({
        accessToken: tokens.access_token,
        expiresIn: tokens.expires_in,
        scope: tokens.scope,
      });
    } catch (error) {
      // Revoked from the Google account page, password change, etc.
      if (error instanceof GoogleOAuthError && error.code === 'invalid_grant') {
        await deleteDriveConnection(user.uid);
        return notConnected(res, 'revoked');
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof HttpError) {
      return res
        .status(error.status)
        .json({ error: error.message, code: error.code });
    }
    console.error('drive-token failed:', error);
    return res.status(500).json({ error: 'Could not get Drive access.' });
  }
}
