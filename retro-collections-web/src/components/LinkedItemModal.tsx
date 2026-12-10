import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';

import { useGetUserItemByIdQuery } from '../api/firestore/firestoreApi';
import CollectorExpandedItem from './CollectorExpandedItem';
import MyExpandedItem from './MyExpandedItem';

/**
 * Opens an item's details from the ?item=<id> of a shared link (see
 * utils/itemLinks.ts), whether or not the item is on the current page of the
 * list. Same look as the list's own modal (ExpandableMotion).
 */
function LinkedItemModal({
  userId,
  isPublicItem,
  collectionId,
  owner,
}: {
  userId: string;
  isPublicItem: boolean;
  collectionId?: string;
  /** The signed-in user owns the item: editable details. */
  owner: boolean;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const itemId = searchParams.get('item');
  const { data: item, isLoading } = useGetUserItemByIdQuery(
    { userId, isPublicItem, collectionId, itemId: itemId ?? '' },
    { skip: !itemId || !userId }
  );

  if (!itemId) return null;

  const close = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('item');
    setSearchParams(next, { replace: true });
  };

  let content;
  if (isLoading) {
    content = (
      <div className="flex justify-center p-10">
        <span className="loading loading-spinner" />
      </div>
    );
  } else if (!item) {
    content = (
      <div className="p-6 space-y-3">
        <p>This item was not found: it may have been deleted or moved.</p>
        <button type="button" className="btn btn-sm" onClick={close}>
          Close
        </button>
      </div>
    );
  } else if (owner) {
    content = (
      <MyExpandedItem
        item={item}
        userId={userId}
        isPublicItem={isPublicItem}
        collectionId={collectionId}
        readonly={false}
        onClose={close}
      />
    );
  } else {
    content = <CollectorExpandedItem item={item} onClose={close} />;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-0 sm:p-6"
      onClick={close}
    >
      <div
        className="h-full w-full max-h-none overflow-x-hidden overflow-y-auto rounded-none bg-base-200 p-0 sm:p-4 shadow-2xl sm:h-auto sm:max-w-5xl sm:max-h-[90vh] sm:rounded-xl sm:p-6"
        onClick={(event) => event.stopPropagation()}
      >
        {content}
      </div>
    </div>,
    document.body
  );
}

export default LinkedItemModal;
