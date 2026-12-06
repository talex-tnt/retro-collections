import { useEffect, useRef } from 'react';

import type { Draft } from './api';

type Listener = { onDraft?: (draft: Draft) => void; onDeleted?: (id: string) => void };

/** Server-Sent Events from /api/events; reconnects by itself. */
export const useLiveDrafts = (listener: Listener) => {
  const ref = useRef(listener);
  ref.current = listener;

  useEffect(() => {
    const source = new EventSource('/api/events');
    source.addEventListener('draft', (event) => ref.current.onDraft?.(JSON.parse((event as MessageEvent).data)));
    source.addEventListener('deleted', (event) =>
      ref.current.onDeleted?.(JSON.parse((event as MessageEvent).data).id)
    );
    return () => source.close();
  }, []);
};
