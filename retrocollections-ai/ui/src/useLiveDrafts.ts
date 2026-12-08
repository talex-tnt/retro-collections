import { useEffect, useRef } from 'react';

import type { Draft } from './api';

/*
 * Live updates from /api/events (Server-Sent Events), shared by the whole tab.
 *
 * The page is plain HTTP/1.1, where the browser allows only 6 connections per
 * host across all tabs: an event stream left open in every tab (including
 * background ones) can use them up and make the page hang. So the stream is
 * open only while the tab is visible. A watchdog reopens it when the server's
 * pings stop (e.g. a phone that went to sleep), and every (re)connection tells
 * the listeners to reload, since events sent meanwhile were missed.
 */

type Listener = {
  onDraft?: (draft: Draft) => void;
  onDeleted?: (id: string) => void;
  /** The stream (re)connected: reload what is shown. */
  onResync?: () => void;
};

const listeners = new Set<{ current: Listener }>();
let source: EventSource | null = null;
let lastEvent = 0;
let watchdog: number | undefined;

const SILENCE_MS = 40 * 1000; // the server pings every 15 s

const close = () => {
  source?.close();
  source = null;
  window.clearInterval(watchdog);
  watchdog = undefined;
};

const open = () => {
  close();
  if (listeners.size === 0 || document.visibilityState !== 'visible') return;
  const stream = new EventSource('/api/events');
  source = stream;
  lastEvent = Date.now();
  const touch = () => {
    lastEvent = Date.now();
  };
  stream.addEventListener('open', () => {
    touch();
    listeners.forEach((listener) => listener.current.onResync?.());
  });
  stream.addEventListener('ping', touch);
  stream.addEventListener('draft', (event) => {
    touch();
    const draft = JSON.parse((event as MessageEvent).data) as Draft;
    listeners.forEach((listener) => listener.current.onDraft?.(draft));
  });
  stream.addEventListener('deleted', (event) => {
    touch();
    const { id } = JSON.parse((event as MessageEvent).data) as { id: string };
    listeners.forEach((listener) => listener.current.onDeleted?.(id));
  });
  watchdog = window.setInterval(() => {
    if (Date.now() - lastEvent > SILENCE_MS) open();
  }, 5000);
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') open();
  else close();
});
window.addEventListener('online', () => open());
window.addEventListener('pagehide', close);

export const useLiveDrafts = (listener: Listener) => {
  const ref = useRef(listener);
  ref.current = listener;

  useEffect(() => {
    const entry = ref;
    listeners.add(entry);
    if (!source) open();
    return () => {
      listeners.delete(entry);
      if (listeners.size === 0) close();
    };
  }, []);
};
