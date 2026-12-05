import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Renders full-screen overlays on <body>. With the animated background on,
 * the glass panels get a backdrop-filter, which makes them the containing
 * block of `position: fixed` descendants: a modal rendered inside one would
 * be trapped in the panel instead of covering the screen.
 */
export default function BodyPortal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}
