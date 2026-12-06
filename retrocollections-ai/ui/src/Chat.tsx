import { useEffect, useRef, useState } from 'react';

import { api, type Draft, type Status } from './api';

export default function Chat({
  draft,
  status,
  onError,
}: {
  draft: Draft;
  status: Status | null;
  onError: (message: string | null) => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const locked = draft.status !== 'draft';

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [draft.messages.length, draft.busy]);

  const hasNewPhotos = draft.photos.some((photo) => !photo.seenByAi);
  const canSend = !locked && !draft.busy && (text.trim().length > 0 || hasNewPhotos);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    onError(null);
    try {
      await api.sendMessage(draft.id, text);
      setText('');
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const photoLabel = (id: string) => draft.photos.find((photo) => photo.id === id)?.label ?? '?';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-base-100 border border-base-300 rounded-2xl">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-base-300">
        <span className="text-sm font-semibold">Chat</span>
        {status && status.models.length > 1 && (
          <select
            className="select select-xs select-ghost ml-auto max-w-48"
            value={draft.model}
            disabled={locked}
            onChange={(event) => api.updateDraft(draft.id, { model: event.target.value }).catch((err) => onError(err.message))}
            aria-label="Modello"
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
            Aggiungi le foto nella scheda Bozza, poi scrivi cosa vuoi fare oppure premi Invia per una bozza automatica.
          </p>
        )}
        {draft.messages.map((message) => {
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
                {message.text || (mine ? '(nessun testo)' : '')}
                {mine && message.photoIds && message.photoIds.length > 0 && (
                  <div className="text-[11px] opacity-70 mt-1">
                    📷 {message.photoIds.map(photoLabel).join(', ')}
                  </div>
                )}
              </div>
            </div>
          );
        })}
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
          placeholder={locked ? 'Bozza salvata' : 'Es. "il taglio della p2 è troppo stretto"'}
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
          <button type="submit" className="btn btn-primary" disabled={sending || !canSend}>
            Invia
          </button>
        )}
      </form>
    </div>
  );
}
