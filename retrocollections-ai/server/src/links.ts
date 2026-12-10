import { config } from './config.js';

/*
 * Links to the website (retro-collections-web/src/utils/itemLinks.ts):
 * #/item/<user>/<public|private>/<collection|spare>/<item> opens the item's
 * collection with its details (owner: My Collections, others: public page).
 */

const ITEM_PATH = /^main\/data\/[^/]+\/(public|private)\/users\/([^/]+)\/(?:collections\/([^/]+)\/)?items\/([^/]+)$/;

export const siteItemLink = (itemPath: string | undefined) => {
  const match = itemPath?.match(ITEM_PATH);
  if (!match) return null;
  const [, visibility, userId, collectionId, itemId] = match;
  return `${config.siteUrl.replace(/\/$/, '')}/#/item/${userId}/${visibility}/${collectionId ?? 'spare'}/${itemId}`;
};
