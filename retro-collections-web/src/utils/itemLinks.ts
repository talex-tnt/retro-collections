/**
 * Shareable links to an item or a collection.
 *
 * One link for everyone: #/item/<userId>/<public|private>/<collectionId>/<itemId>
 * (collectionId "spare" for items outside any collection). SharedLinkPage
 * sends the owner to My Collections and everybody else to the collector's
 * public page, with the item's details open (?item=<itemId>).
 */

export type LinkVisibility = 'public' | 'private';

/** Collection id used in links for items that aren't in a collection. */
export const SPARE = 'spare';

export interface ItemLinkTarget {
  userId: string;
  isPublic: boolean;
  collectionId?: string | null;
  itemId: string;
}

const visibilityOf = (isPublic: boolean): LinkVisibility =>
  isPublic ? 'public' : 'private';

export const itemLinkPath = ({
  userId,
  isPublic,
  collectionId,
  itemId,
}: ItemLinkTarget) =>
  `/item/${userId}/${visibilityOf(isPublic)}/${collectionId || SPARE}/${itemId}`;

export const collectionLinkPath = ({
  userId,
  isPublic,
  collectionId,
}: Omit<ItemLinkTarget, 'itemId'>) =>
  `/collection/${userId}/${visibilityOf(isPublic)}/${collectionId || SPARE}`;

/** Full URL of an in-app path, for the clipboard. */
export const absoluteAppUrl = (path: string) =>
  `${window.location.origin}${window.location.pathname}#${path}`;

/** Where a link leads: My Collections for the owner, the public page otherwise. */
export const resolveLinkTarget = ({
  currentUserId,
  userId,
  visibility,
  collectionId,
  itemId,
}: {
  currentUserId: string | null;
  userId: string;
  visibility: LinkVisibility;
  collectionId: string;
  itemId?: string;
}): string | null => {
  const query = itemId ? `?item=${encodeURIComponent(itemId)}` : '';
  if (currentUserId === userId) {
    return collectionId === SPARE
      ? `/my-collections/${visibility}/spare${query}`
      : `/my-collections/${visibility}/collections/${collectionId}${query}`;
  }
  // Other users only see public things.
  if (visibility !== 'public') return null;
  return collectionId === SPARE
    ? `/collectors/${userId}/spare${query}`
    : `/collectors/${userId}/collections/${collectionId}${query}`;
};
