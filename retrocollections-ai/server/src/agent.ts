import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import { syncFromItem } from './accept.js';
import { CLAUDE_TOKEN_HELP, currentClaudeToken } from './claudeAuth.js';
import { config } from './config.js';
import { addMessage, getDraft, updateDraft } from './drafts.js';
import { SYSTEM_PROMPT } from './prompt.js';
import { createDraftTools, describeDraft, photoForAi } from './tools.js';

/*
 * One Claude Code session per draft, resumed on every message, so the chat
 * keeps its context. Claude Code runs with no built-in tools (no shell, no
 * files, no web): only the draft tools in tools.ts.
 */

const running = new Map<string, AbortController>();

export const isRunning = (draftId: string) => running.has(draftId);

export const stopTurn = (draftId: string) => running.get(draftId)?.abort();

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Claude refused the token (expired, revoked or mistyped).
const isAuthError = (text: string) =>
  /\b401\b|authenticat|oauth token|invalid.{0,20}(api key|token|x-api-key)|token.{0,20}(expired|revoked)|please run \/login/i.test(
    text
  );

const failure = (text: string) =>
  isAuthError(text) ? `Assistant error: ${text}\n\n${CLAUDE_TOKEN_HELP}` : `Assistant error: ${text}`;

const buildMessage = async (draftId: string, userText: string, context = ''): Promise<SDKUserMessage> => {
  const draft = await getDraft(draftId);
  if (!draft) throw new Error('Draft not found.');

  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }
  > = [
    ...(context ? [{ type: 'text' as const, text: context }] : []),
    { type: 'text', text: `Current draft state:\n${JSON.stringify(describeDraft(draft), null, 2)}` },
  ];

  // Photos the AI hasn't seen yet go along with the message.
  const unseen = draft.photos.filter((photo) => !photo.seenByAi);
  for (const photo of unseen) {
    const view = await photoForAi(draftId, photo, false);
    content.push({ type: 'text', text: `Photo ${photo.label} (${view.width}x${view.height}):` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: view.image.data } });
  }
  content.push({ type: 'text', text: `Owner: ${userText.trim() || '(no text: catalogue the photos)'}` });

  if (unseen.length) {
    await updateDraft(draftId, (current) => {
      for (const photo of current.photos) {
        if (unseen.some((entry) => entry.id === photo.id)) photo.seenByAi = true;
      }
    });
  }

  return {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    origin: { kind: 'human' },
  } as SDKUserMessage;
};

const describeToolUse = (name: string, input: Record<string, unknown>) => {
  const short = name.replace(/^mcp__retro__/, '');
  switch (short) {
    case 'view_photo':
      return `Looking at photo ${input.photo}${input.edited ? ' (cropped)' : ''}`;
    case 'list_collections':
      return 'Reading the collections';
    case 'list_tags':
      return 'Reading the tags';
    case 'get_draft':
      return null;
    default:
      return null; // the tools report their own activity
  }
};

/** Sends the owner's message to Claude and records the reply in the draft. */
export const runTurn = async (draftId: string, userText: string) => {
  if (running.has(draftId)) throw new Error('The assistant is still answering.');
  const controller = new AbortController();
  running.set(draftId, controller);

  const draft = await updateDraft(draftId, (current) => {
    current.busy = true;
  });

  const activity = (text: string) => void addMessage(draftId, { role: 'activity', text });

  try {
    const cwd = path.join(config.dataDir, 'agent');
    await mkdir(cwd, { recursive: true });
    let context = '';
    if (draft.status === 'accepted') {
      // The owner may have edited the item on the website meanwhile.
      const exists = await syncFromItem(draftId).catch(() => true);
      context = exists
        ? 'This item is already saved in the collection; the draft below shows its current title, description and tags (reloaded from the collection unless the owner has unsaved changes). Apply the requested corrections with update_draft; they reach the collection when the owner presses "Save changes".'
        : 'The saved item no longer exists in the collection (deleted on the website?). Tell the owner; nothing can be changed.';
    }
    const message = await buildMessage(draftId, userText, context);

    async function* prompt() {
      yield message;
    }

    const conversation = query({
      prompt: prompt(),
      options: {
        abortController: controller,
        cwd,
        model: draft.model || config.defaultModel,
        resume: draft.sessionId,
        systemPrompt: SYSTEM_PROMPT,
        tools: [],
        mcpServers: { retro: createDraftTools(draftId, activity) },
        allowedTools: ['mcp__retro'],
        permissionMode: 'dontAsk',
        settingSources: [],
        maxTurns: 40,
        env: {
          ...process.env,
          ...(currentClaudeToken() ? { CLAUDE_CODE_OAUTH_TOKEN: currentClaudeToken() } : {}),
          CLAUDE_AGENT_SDK_CLIENT_APP: `retrocollections-ai/${config.version}`,
        },
      },
    });

    for await (const event of conversation) {
      if (event.type === 'system' && event.subtype === 'init' && event.session_id !== draft.sessionId) {
        await updateDraft(draftId, (current) => {
          current.sessionId = event.session_id;
        });
      } else if (event.type === 'assistant') {
        if (event.error === 'authentication_failed') {
          // Claude Code reports a refused token as a synthetic assistant reply.
          const text = event.message.content
            .map((block) => (block.type === 'text' ? block.text : ''))
            .join(' ')
            .trim();
          await addMessage(draftId, {
            role: 'error',
            text: `Assistant error: ${text || 'authentication failed'}\n\n${CLAUDE_TOKEN_HELP}`,
          });
          continue;
        }
        for (const block of event.message.content) {
          if (block.type === 'text' && block.text.trim()) {
            await addMessage(draftId, { role: 'assistant', text: block.text.trim() });
          } else if (block.type === 'tool_use') {
            const label = describeToolUse(block.name, block.input as Record<string, unknown>);
            if (label) activity(label);
          }
        }
      } else if (event.type === 'result' && event.subtype !== 'success') {
        const detail = 'errors' in event && Array.isArray(event.errors) ? event.errors.join('; ') : event.subtype;
        await addMessage(draftId, { role: 'error', text: failure(detail) });
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      await addMessage(draftId, { role: 'activity', text: 'Stopped' });
    } else {
      console.error(`[agent] draft ${draftId}:`, error);
      await addMessage(draftId, { role: 'error', text: failure(errorText(error)) });
    }
  } finally {
    running.delete(draftId);
    await updateDraft(draftId, (current) => {
      current.busy = false;
    }).catch(() => undefined);
  }
};
