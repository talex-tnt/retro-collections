import type { VercelRequest, VercelResponse } from '@vercel/node';

export const getAllowedOrigins = () =>
  (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

/**
 * Sets CORS headers for the site's origins. Returns true when the request was
 * a preflight and has already been answered.
 */
export const applyCors = (
  req: VercelRequest,
  res: VercelResponse,
  methods: string[]
) => {
  const origin = req.headers['origin'];
  const allowed = !!origin && getAllowedOrigins().includes(origin);

  res.setHeader('Access-Control-Allow-Origin', allowed ? origin : 'null');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader(
    'Access-Control-Allow-Methods',
    [...methods, 'OPTIONS'].join(',')
  );
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Accept, Content-Type, Authorization'
  );

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return true;
  }
  return false;
};

/** Absolute URL of this deployment's function, e.g. for OAuth redirects. */
export const getPublicBaseUrl = (req: VercelRequest) => {
  const configured = process.env.PUBLIC_BASE_URL?.replace(/\/$/, '');
  if (configured) return configured;
  const host = req.headers['x-forwarded-host'] ?? req.headers['host'];
  return `https://${host}`;
};
