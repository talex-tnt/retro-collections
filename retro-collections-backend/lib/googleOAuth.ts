/** Authorization-code flow for the site's Google OAuth web client. */

export const DRIVE_READ_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const SCOPES = ['openid', 'email', DRIVE_READ_SCOPE, DRIVE_FILE_SCOPE];

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export class GoogleOAuthError extends Error {
  /** Google's error code, e.g. "invalid_grant" for a revoked refresh token. */
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const getClient = () => {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      'GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET must be set.'
    );
  }
  return { clientId, clientSecret };
};

export const callbackUrl = (baseUrl: string) =>
  `${baseUrl}/api/drive-oauth-callback`;

export const buildAuthUrl = ({
  baseUrl,
  state,
  loginHint,
}: {
  baseUrl: string;
  state: string;
  loginHint?: string;
}) => {
  const params = new URLSearchParams({
    client_id: getClient().clientId,
    redirect_uri: callbackUrl(baseUrl),
    response_type: 'code',
    scope: SCOPES.join(' '),
    // offline + consent: Google returns a refresh token every time.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  if (loginHint) params.set('login_hint', loginHint);
  return `${AUTH_URL}?${params}`;
};

interface TokenResponse {
  access_token: string;
  expires_in: number;
  scope: string;
  refresh_token?: string;
  id_token?: string;
}

const postToken = async (body: Record<string, string>) => {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const data = (await response.json().catch(() => ({}))) as TokenResponse & {
    error?: string;
    error_description?: string;
  };
  if (!response.ok) {
    throw new GoogleOAuthError(
      data.error ?? `http_${response.status}`,
      data.error_description ?? data.error ?? 'Google token request failed.'
    );
  }
  return data;
};

export const exchangeCode = (baseUrl: string, code: string) => {
  const { clientId, clientSecret } = getClient();
  return postToken({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: callbackUrl(baseUrl),
  });
};

export const refreshAccessToken = (refreshToken: string) => {
  const { clientId, clientSecret } = getClient();
  return postToken({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  });
};

export const revokeToken = async (token: string) => {
  await fetch(REVOKE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
  }).catch(() => undefined);
};

/**
 * Email from the ID token returned by the token endpoint. It came straight
 * from Google over TLS, so the payload can be read without verifying the
 * signature (OpenID Connect Core 3.1.3.7).
 */
export const emailFromIdToken = (idToken: string | undefined) => {
  if (!idToken) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8')
    ) as { email?: string };
    return payload.email ?? null;
  } catch {
    return null;
  }
};

export const hasScope = (scope: string, wanted: string) =>
  scope.split(' ').includes(wanted);
