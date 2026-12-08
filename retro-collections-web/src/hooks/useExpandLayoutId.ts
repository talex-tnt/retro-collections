import { useEffect, useState } from 'react';

/**
 * Shared-layout id for a list row that opens in ExpandableMotion's modal.
 *
 * framer-motion measures every element that has a layoutId whenever the tree
 * changes (each measure forces a full page layout), so giving one to every row
 * of a long list freezes the page while it loads (seconds with a few hundred
 * items). The row gets its layoutId only once it's about to be opened (pointer
 * over it, touch or keyboard focus) and keeps it while the modal is open and
 * shortly after, so the open/close animation still runs.
 */
export const useExpandLayoutId = (layoutId: string, isExpanded?: boolean) => {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (isExpanded) return;
    // Give the closing animation time to land back on the row.
    const timer = window.setTimeout(() => setArmed(false), 800);
    return () => window.clearTimeout(timer);
  }, [isExpanded]);

  const arm = () => setArmed(true);
  return {
    layoutId: armed || isExpanded ? layoutId : undefined,
    onPointerEnter: arm,
    onPointerDown: arm,
    onFocusCapture: arm,
  };
};
