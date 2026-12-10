import { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { onAuthStateChanged } from 'firebase/auth';

import { auth } from '../lib/firebase';
import { resolveLinkTarget, type LinkVisibility } from '../utils/itemLinks';

/**
 * Entry point of shared links (#/item/... and #/collection/..., see
 * utils/itemLinks.ts): waits for the sign-in state, then redirects.
 */
function SharedLinkPage() {
  const { userId = '', visibility, collectionId = '', itemId } = useParams();
  // undefined: sign-in state not known yet.
  const [currentUserId, setCurrentUserId] = useState<string | null>();

  useEffect(
    () =>
      onAuthStateChanged(auth, (user) => setCurrentUserId(user?.uid ?? null)),
    []
  );

  if (currentUserId === undefined) {
    return (
      <div className="flex justify-center p-10">
        <span className="loading loading-spinner" />
      </div>
    );
  }

  if (visibility !== 'public' && visibility !== 'private') {
    return <div className="alert alert-error">This link is not valid.</div>;
  }

  if (!currentUserId) {
    return (
      <div className="alert alert-info">
        Sign in (top right) to open this {itemId ? 'item' : 'collection'}.
      </div>
    );
  }

  const target = resolveLinkTarget({
    currentUserId,
    userId,
    visibility: visibility as LinkVisibility,
    collectionId,
    itemId,
  });
  if (!target) {
    return (
      <div className="alert alert-warning">
        This {itemId ? 'item' : 'collection'} is private: only its owner can
        open it.
      </div>
    );
  }
  return <Navigate to={target} replace />;
}

export default SharedLinkPage;
