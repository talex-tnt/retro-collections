import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from './config.js';

/*
 * The Claude token (from `claude setup-token`) lasts one year. It can be
 * renewed from the page: the server runs `claude setup-token` in a pseudo
 * terminal, the page shows the sign-in link, the owner pastes the code back,
 * and the new token is saved in DATA_DIR/auth/claude-token.json (secrets/ is
 * read-only in the container). That file wins over CLAUDE_CODE_OAUTH_TOKEN
 * from secrets/claude.env, and is used from the next message on: no restart.
 * The token never goes through the AI.
 */

const DAY = 24 * 60 * 60 * 1000;
const tokenFile = () => path.join(config.dataDir, 'auth', 'claude-token.json');
const TOKEN_RE = /sk-ant-oat01-[A-Za-z0-9_-]{20,}/;

interface StoredToken {
  token: string;
  createdAt: string;
}

const readStored = (): StoredToken | null => {
  try {
    const stored = JSON.parse(readFileSync(tokenFile(), 'utf8')) as StoredToken;
    return TOKEN_RE.test(stored.token) ? stored : null;
  } catch {
    return null;
  }
};

/** The token to give Claude Code: the one renewed from the page, else secrets/claude.env. */
export const currentClaudeToken = () => readStored()?.token ?? process.env.CLAUDE_CODE_OAUTH_TOKEN;

export const claudeTokenStatus = () => {
  const stored = readStored();
  let created: number;
  if (stored) {
    created = Date.parse(stored.createdAt);
  } else {
    if (!process.env.CLAUDE_CODE_OAUTH_TOKEN) return null;
    created = Date.parse(process.env.CLAUDE_TOKEN_CREATED ?? '');
    if (Number.isNaN(created)) {
      try {
        created = statSync(path.join(config.secretsDir, 'claude.env')).mtimeMs;
      } catch {
        return null;
      }
    }
  }
  const expiresAt = created + 365 * DAY;
  return {
    createdAt: new Date(created).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    daysLeft: Math.floor((expiresAt - Date.now()) / DAY),
    renewing: Boolean(session),
  };
};

/** Shown in the chat when Claude refuses the token. */
export const CLAUDE_TOKEN_HELP =
  'The Claude token has expired or was revoked. Press "Renew Claude token" (here or at the top of the page), ' +
  'open the link, sign in to Claude and paste the code back; then send your message again.';

// --- Renewal ------------------------------------------------------------------

/** The Claude Code binary bundled with the Agent SDK for this platform. */
const claudeBinary = () => {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const sdkDir = path.dirname(fileURLToPath(import.meta.resolve('@anthropic-ai/claude-agent-sdk')));
  const names = [`claude-agent-sdk-${process.platform}-${process.arch}`, `claude-agent-sdk-${process.platform}-${process.arch}-musl`];
  const roots = [path.join(sdkDir, 'node_modules', '@anthropic-ai'), path.join(sdkDir, '..')];
  for (const root of roots) {
    for (const name of names) {
      const candidate = path.join(root, name, 'claude');
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error('Claude Code binary not found (set CLAUDE_BIN).');
};

// eslint-disable-next-line no-control-regex
const stripAnsi = (text: string) => text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b[()][A-Z0-9]|\x1b[=>78]/g, '');

let session: { child: ChildProcess; output: string; startedAt: number } | null = null;

const endSession = () => {
  if (!session) return;
  session.child.kill('SIGTERM');
  session = null;
};

const waitFor = <T>(probe: () => T | null, timeoutMs: number) =>
  new Promise<T>((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let value: T | null;
      try {
        value = probe();
      } catch (error) {
        return reject(error);
      }
      if (value) return resolve(value);
      if (!session) return reject(new Error('Claude sign-in stopped unexpectedly.'));
      if (Date.now() - started > timeoutMs) return reject(new Error('Claude sign-in timed out. Try again.'));
      setTimeout(tick, 250);
    };
    tick();
  });

/** Starts `claude setup-token` and returns the sign-in link. */
export const startClaudeRenewal = async () => {
  endSession();
  const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color' };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.ANTHROPIC_API_KEY;
  // `script` gives setup-token the terminal it wants; the wide window keeps
  // the token on one line.
  const command = `stty cols 1000 rows 50; exec '${claudeBinary()}' setup-token`;
  const child = spawn('script', ['-q', '-e', '-c', command, '/dev/null'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const current = { child, output: '', startedAt: Date.now() };
  session = current;
  const collect = (chunk: Buffer) => {
    current.output += chunk.toString('utf8');
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  child.on('exit', () => {
    if (session === current) session = null;
  });
  child.on('error', (error) => {
    console.error('[claude-auth]', error);
    if (session === current) session = null;
  });
  // Give up on an abandoned sign-in.
  setTimeout(() => session === current && endSession(), 15 * 60 * 1000).unref();

  const url = await waitFor(
    () => current.output.match(/https:\/\/claude\.ai\/oauth\/authorize\?[^\s\x07\x1b"'<>]+/)?.[0] ?? null,
    30 * 1000
  );
  return { url };
};

/** Sends the code from the sign-in page and saves the new token. */
export const finishClaudeRenewal = async (code: string) => {
  const current = session;
  if (!current) throw new Error('No Claude sign-in in progress: press "Renew Claude token" again.');
  const cleaned = code.trim();
  if (!cleaned || /\s/.test(cleaned)) throw new Error('Paste the code shown by Claude after signing in.');
  const offset = current.output.length;
  current.child.stdin?.write(cleaned);
  await new Promise((resolve) => setTimeout(resolve, 300));
  current.child.stdin?.write('\r');

  const token = await waitFor(() => {
    const text = stripAnsi(current.output.slice(offset));
    const found = text.match(TOKEN_RE)?.[0];
    if (found) return found;
    // setup-token marks a refused code with "✘ <reason>".
    const refused = text.match(/✘\s*([^\r\n]+)/)?.[1];
    if (refused) throw new Error(`Claude refused the code: ${refused.trim()}`);
    return null;
  }, 60 * 1000).catch((error: Error) => {
    // Start over on any failure: the half-typed code would stay in its prompt.
    endSession();
    throw error;
  });
  endSession();

  await mkdir(path.dirname(tokenFile()), { recursive: true, mode: 0o700 });
  await chmod(path.dirname(tokenFile()), 0o700);
  const temp = `${tokenFile()}.tmp`;
  const stored: StoredToken = { token, createdAt: new Date().toISOString() };
  await writeFile(temp, JSON.stringify(stored), { mode: 0o600 });
  await rename(temp, tokenFile());
  console.log('[claude-auth] new Claude token saved');
  return claudeTokenStatus();
};

export const cancelClaudeRenewal = () => endSession();
