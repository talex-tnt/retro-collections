import { useEffect, useRef, useState } from 'react';

import { api, driveThumbUrl, type Draft, type Status } from './api';
import { goTo } from './App';
import ClaudeTokenRenew from './ClaudeTokenRenew';
import { waitForDraft } from './uploadQueue';

/** Text with its http(s) URLs as links (e.g. the assistant's links to the website). */
function Linkified({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s)\]>"']+)/g);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="link break-all">
            {part}
          </a>
        ) : (
          part
        )
      )}
    </>
  );
}

export default function Chat({
  draft,
  status,
  pendingUploads,
  onError,
}: {
  draft: Draft;
  status: Status | null;
  pendingUploads: number;
  onError: (message: string | null) => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const locked = draft.status === 'accepting';
  const hasNewPhotos = draft.photos.some((photo) => !photo.seenByAi) || pendingUploads > 0;
  const canSend = !locked && !draft.busy && !sending && (text.trim().length > 0 || hasNewPhotos);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [draft.messages.length, draft.busy, waiting]);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    onError(null);
    try {
      // The assistant should see every photo: wait for the uploads first.
      if (pendingUploads > 0) {
        setWaiting(true);
        await waitForDraft(draft.id);
        setWaiting(false);
      }
      await api.sendMessage(draft.id, text);
      setText('');
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setWaiting(false);
      setSending(false);
    }
  };

  const photoLabel = (id: string) => draft.photos.find((photo) => photo.id === id)?.label ?? '?';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-base-100 border border-base-300 rounded-2xl">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-base-300">
        <span className="text-sm font-semibold">Assistant</span>
        {status && status.models.length > 1 && (
          <select
            className="select select-xs select-ghost ml-auto max-w-48"
            value={draft.model}
            disabled={locked}
            onChange={(event) =>
              api.updateDraft(draft.id, { model: event.target.value }).catch((err: Error) => onError(err.message))
            }
            aria-label="Model"
          >
            {status.models.map((model) => (
              <option key={model}>{model}</option>
            ))}
          </select>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-0">
        {draft.messages.length === 0 && (
          <p className="text-sm opacity-60">
            Tell the assistant what you know about the item (e.g. "Crash Bandicoot PAL, Italian, manual missing"), or
            just press Send to let it work from the photos. You can write in any language.
          </p>
        )}
        {draft.messages.map((message) => {
          if (message.link) {
            const { draftId, label, previewId } = message.link;
            return (
              <div key={message.id} className="pl-1">
                <button
                  type="button"
                  className="btn btn-outline btn-primary h-auto min-h-0 py-1 gap-2"
                  onClick={() => goTo(draftId)}
                >
                  {previewId && (
                    <img src={driveThumbUrl(previewId)} alt="" className="h-10 w-10 object-cover rounded" />
                  )}
                  Open “{label}” →
                </button>
              </div>
            );
          }
          if (message.role === 'activity') {
            return (
              <div key={message.id} className="text-[11px] opacity-50 pl-1">
                · {message.text}
              </div>
            );
          }
          const mine = message.role === 'user';
          return (
            <div key={message.id} className={`chat ${mine ? 'chat-end' : 'chat-start'}`}>
              <div
                className={`chat-bubble whitespace-pre-wrap text-sm ${
                  mine ? 'chat-bubble-primary' : message.role === 'error' ? 'chat-bubble-error' : ''
                }`}
              >
                {message.text ? <Linkified text={message.text} /> : mine ? '(no text)' : ''}
                {message.role === 'error' && /Renew Claude token/.test(message.text) && (
                  <div className="mt-2 text-base-content bg-base-100 rounded p-2">
                    <ClaudeTokenRenew />
                  </div>
                )}
                {mine && message.photoIds && message.photoIds.length > 0 && (
                  <div className="text-[11px] opacity-70 mt-1">📷 {message.photoIds.map(photoLabel).join(', ')}</div>
                )}
              </div>
            </div>
          );
        })}
        {waiting && (
          <div className="text-xs opacity-70 pl-1">
            <span className="loading loading-spinner loading-xs mr-1" />
            Waiting for {pendingUploads} photo(s) to finish uploading, then sending…
          </div>
        )}
        {draft.busy && (
          <div className="chat chat-start">
            <div className="chat-bubble">
              <span className="loading loading-dots loading-sm" />
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        className="p-2 border-t border-base-300 flex gap-2 items-end"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          className="textarea textarea-bordered flex-1 min-h-11 text-base"
          rows={1}
          placeholder={
            locked
              ? 'Saving…'
              : draft.status === 'accepted'
                ? 'Fix the saved item, e.g. "the tags are wrong"'
                : 'e.g. "the crop of p2 cuts the box"'
          }
          value={text}
          disabled={locked}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !('ontouchstart' in window)) {
              event.preventDefault();
              void send();
            }
          }}
        />
        {draft.busy ? (
          <button type="button" className="btn btn-outline" onClick={() => api.stop(draft.id)}>
            Stop
          </button>
        ) : (
          <button type="submit" className="btn btn-primary" disabled={!canSend}>
            {sending ? <span className="loading loading-spinner loading-xs" /> : 'Send'}
          </button>
        )}
      </form>
    </div>
  );
}
