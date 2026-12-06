import type { TagInfo } from './api';

const EMPTY_STYLE: TagInfo['style'] = { backgroundColor: null, foregroundColor: null, imageUrl: null };

/** Same look as the website's TagBadge (retro-collections-web/src/components/TagBadge.tsx). */
export default function TagBadge({
  tag,
  style = EMPTY_STYLE,
  isNew = false,
  onRemove,
  onClick,
}: {
  tag: string;
  style?: TagInfo['style'];
  /** Not among the user's tags yet: created when the draft is saved. */
  isNew?: boolean;
  onRemove?: (tag: string) => void;
  onClick?: () => void;
}) {
  return (
    <span
      className={
        'badge badge-outline flex items-center' +
        (style.imageUrl ? ' p-0 px-0 gap-0' : ' gap-2 py-3 px-2.5') +
        (isNew ? ' border-dashed border-warning' : '') +
        (onClick ? ' cursor-pointer' : '')
      }
      style={{
        backgroundColor: style.backgroundColor || undefined,
        color: style.foregroundColor || undefined,
      }}
      title={isNew ? `${tag} (new tag)` : tag}
      onClick={onClick}
    >
      {style.imageUrl ? (
        <img
          src={style.imageUrl}
          alt={tag}
          className={`max-w-[100px] max-h-[22px] object-contain shrink-0 ${
            style.backgroundColor === 'transparent' ? 'px-0' : 'px-2'
          }`}
          loading="lazy"
        />
      ) : (
        <span className="truncate max-w-[120px]">{tag}</span>
      )}
      {onRemove && (
        <button
          type="button"
          className="mx-2 text-xs text-error hover:text-error-content font-bold transition-colors"
          aria-label={`Remove tag ${tag}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(tag);
          }}
        >
          ×
        </button>
      )}
    </span>
  );
}
