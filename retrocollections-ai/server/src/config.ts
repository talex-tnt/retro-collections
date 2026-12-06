import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export type AppEnv = 'dev' | 'prod';

// Public Firebase web configs, the same ones the web app ships.
const FIREBASE_WEB = {
  prod: {
    apiKey: 'AIzaSyCD8zIM4SOBkLIzzLpZuagq688BwXfohDg',
    authDomain: 'retro-collections-prod.firebaseapp.com',
    projectId: 'retro-collections-prod',
    appId: '1:509856353620:web:6bac6b42759eb94a4e0cc1',
  },
  dev: {
    apiKey: 'AIzaSyB4YnIk0kbBTKDiHOgXpVOaYIxLdchItzQ',
    authDomain: 'retro-collections-dev.firebaseapp.com',
    projectId: 'retro-collections-dev',
    appId: '1:473822754233:web:0de2e6930818d3a2ea7268',
  },
} as const;

const DEFAULTS = {
  prod: {
    backendUrl: 'https://retro-collections.vercel.app/api',
    siteUrl: 'https://talex-tnt.github.io/retro-collections/',
  },
  dev: {
    backendUrl: 'https://retro-collections-dev.vercel.app/api',
    siteUrl: 'https://talex-tnt.github.io/retro-collections-develop/',
  },
} as const;

/** Models offered in the UI. The first one is the default. */
const DEFAULT_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

const readEnv = (name: string, fallback?: string) => {
  const value = process.env[name]?.trim();
  if (value) return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing environment variable ${name}.`);
};

const appEnv = readEnv('APP_ENV', 'dev');
if (appEnv !== 'dev' && appEnv !== 'prod') {
  throw new Error(`APP_ENV must be "dev" or "prod", got "${appEnv}".`);
}

const dataDir = path.resolve(readEnv('DATA_DIR', './data'));
const secretsDir = path.resolve(readEnv('SECRETS_DIR', './secrets'));
const serviceAccountFile = path.resolve(
  secretsDir,
  readEnv('FIREBASE_SERVICE_ACCOUNT_FILE', `firebase-service-account-${appEnv}.json`)
);

const models = readEnv('AI_MODELS', DEFAULT_MODELS.join(','))
  .split(',')
  .map((model) => model.trim())
  .filter(Boolean);

export const config = {
  appEnv: appEnv as AppEnv,
  port: Number(readEnv('PORT', '8080')),
  dataDir,
  serviceAccountFile,
  /** Firebase UID of the collection owner the assistant works for. */
  userUid: readEnv('USER_UID', ''),
  firebaseWeb: FIREBASE_WEB[appEnv as AppEnv],
  backendUrl: readEnv('BACKEND_URL', DEFAULTS[appEnv as AppEnv].backendUrl).replace(
    /\/$/,
    ''
  ),
  siteUrl: readEnv('SITE_URL', DEFAULTS[appEnv as AppEnv].siteUrl),
  models,
  defaultModel: readEnv('AI_DEFAULT_MODEL', models[0]),
  /** Drive folder the AI starts browsing from; "root" is My Drive. */
  driveRootFolderId: readEnv('DRIVE_ROOT_FOLDER_ID', 'root'),
  /** Longest side of photos uploaded to Drive; 0 keeps the original size. */
  driveImageMaxSize: Number(readEnv('DRIVE_IMAGE_MAX_SIZE', '0')),
  /** Longest side of photos sent to the AI. */
  aiImageMaxSize: Number(readEnv('AI_IMAGE_MAX_SIZE', '1568')),
  /** Days a saved draft (photos already on Drive) is kept. */
  acceptedKeepDays: Number(readEnv('ACCEPTED_KEEP_DAYS', '3')),
  /** Days an untouched, unsaved draft is kept. */
  draftKeepDays: Number(readEnv('DRAFT_KEEP_DAYS', '30')),
  /** Cap on DATA_DIR (drafts, photos, Claude sessions), in MB. */
  dataMaxMb: Number(readEnv('DATA_MAX_MB', '2048')),
  version: readEnv('APP_VERSION', readPackageVersion()),
  commit: readEnv('GIT_COMMIT', 'unknown'),
  buildDate: readEnv('BUILD_DATE', 'unknown'),
  uiDir: path.resolve(readEnv('UI_DIR', path.join(import.meta.dirname, '../../ui/dist'))),
};

function readPackageVersion() {
  const file = path.join(import.meta.dirname, '../../package.json');
  if (!existsSync(file)) return '0.0.0';
  return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version;
}

export const missingSetup = () => {
  const missing: string[] = [];
  if (!config.userUid) missing.push('USER_UID');
  if (!existsSync(config.serviceAccountFile)) {
    missing.push(`service account file ${config.serviceAccountFile}`);
  }
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    missing.push('CLAUDE_CODE_OAUTH_TOKEN');
  }
  return missing;
};

/*
 * The Claude token from `claude setup-token` lasts one year. Its creation date
 * is CLAUDE_TOKEN_CREATED (written by scripts/renew-claude-token.sh), or else
 * the date secrets/claude.env was last changed.
 */
export const claudeTokenStatus = () => {
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN) return null;
  let created = Date.parse(process.env.CLAUDE_TOKEN_CREATED ?? '');
  if (Number.isNaN(created)) {
    try {
      created = statSync(path.join(secretsDir, 'claude.env')).mtimeMs;
    } catch {
      return null;
    }
  }
  const expiresAt = created + 365 * 24 * 60 * 60 * 1000;
  return {
    createdAt: new Date(created).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    daysLeft: Math.floor((expiresAt - Date.now()) / (24 * 60 * 60 * 1000)),
  };
};

/** Shown when Claude refuses the token. */
export const CLAUDE_TOKEN_HELP =
  'The Claude token has expired or was revoked. Renew it with one command, then retry: ' +
  'on the Raspberry Pi run ~/docker/retrocollections-ai/renew-claude-token.sh ' +
  '(or from the Mac: retrocollections-ai/scripts/deploy.sh --renew-claude-token).';
