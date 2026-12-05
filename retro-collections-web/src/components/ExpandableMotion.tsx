import { type ReactElement, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';

type ExpandableMotionProps<P = unknown> = {
  children: ReactElement<P>;
  renderExpanded?: (props: P & { onClose: () => void }) => ReactElement;
};

export function ExpandableMotion<P>({
  children,
  renderExpanded,
}: ExpandableMotionProps<P>) {
  const [expanded, setExpanded] = useState(false);

  const childProps = children.props as P;

  const open = () => setExpanded(true);
  const close = () => setExpanded(false);

  // Inject ONLY expansion behavior, nothing else
  const normal = {
    ...children,
    props: {
      ...childProps,
      onExpand: open,
      isExpanded: expanded,
    },
  };

  const expandedView = renderExpanded
    ? renderExpanded({ ...childProps, onClose: close })
    : children;

  return (
    <>
      {/* NORMAL STATE */}
      {normal}

      {/* MODAL STATE: portalled to <body>. An ancestor with transform or
          backdrop-filter (the synthwave glass panels) would otherwise become
          the containing block of `position: fixed`, trapping the modal inside
          the list panel instead of covering the screen. */}
      {createPortal(
        <AnimatePresence>
          {expanded && (
            <motion.div
              className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-0 sm:p-6"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={close}
            >
              <motion.div
                layoutId={`expandable-${(childProps as { item?: { id: string } }).item?.id}`}
                className="h-full w-full max-h-none overflow-x-hidden overflow-y-auto rounded-none bg-base-200 p-0 sm:p-4 shadow-2xl sm:h-auto sm:max-w-5xl sm:max-h-[90vh] sm:rounded-xl sm:p-6"
                onClick={(e) => e.stopPropagation()}
              >
                {expandedView}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}
