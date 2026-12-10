import { useState } from 'react';
import { FiCheck, FiLink } from 'react-icons/fi';

import { absoluteAppUrl } from '../utils/itemLinks';

/** Copies the full URL of an in-app path (see utils/itemLinks.ts). */
function CopyLinkButton({
  path,
  label = 'Copy link',
  className = 'btn btn-sm btn-ghost',
}: {
  path: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    const url = absoluteAppUrl(path);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard not available (e.g. not HTTPS): let the user copy it.
      window.prompt('Copy this link:', url);
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button
      type="button"
      className={className}
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        void copy();
      }}
    >
      {copied ? (
        <FiCheck className="w-4 h-4 text-success" />
      ) : (
        <FiLink className="w-4 h-4" />
      )}
    </button>
  );
}

export default CopyLinkButton;
