import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';

import { api, photoUrl, type CropBox, type Draft, type DraftPhoto } from './api';

type Mode = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'new';
const MIN = 0.03;
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/**
 * Crop and rotate one photo. The image shown is the rotated, uncropped photo;
 * the crop is a box in fractions of it, like on the server.
 */
export default function CropEditor({
  draft,
  photo,
  onClose,
  onError,
}: {
  draft: Draft;
  photo: DraftPhoto;
  onClose: () => void;
  onError: (message: string | null) => void;
}) {
  const [crop, setCrop] = useState<CropBox>(photo.crop ?? { x: 0, y: 0, width: 1, height: 1 });
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const areaRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: Mode; startX: number; startY: number; start: CropBox } | null>(null);

  const point = (event: ReactPointerEvent) => {
    const rect = areaRef.current!.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  };

  const begin = (mode: Mode) => (event: ReactPointerEvent) => {
    event.stopPropagation();
    event.preventDefault();
    (event.target as Element).setPointerCapture(event.pointerId);
    const { x, y } = point(event);
    const start = mode === 'new' ? { x, y, width: 0, height: 0 } : crop;
    drag.current = { mode, startX: x, startY: y, start };
    if (mode === 'new') setCrop(start);
  };

  const moveTo = (event: ReactPointerEvent) => {
    const state = drag.current;
    if (!state) return;
    const { x, y } = point(event);
    const dx = x - state.startX;
    const dy = y - state.startY;
    const s = state.start;
    let next: CropBox;
    switch (state.mode) {
      case 'move':
        next = { ...s, x: clamp(s.x + dx, 0, 1 - s.width), y: clamp(s.y + dy, 0, 1 - s.height) };
        break;
      case 'new':
        next = {
          x: Math.min(state.startX, x),
          y: Math.min(state.startY, y),
          width: Math.abs(x - state.startX),
          height: Math.abs(y - state.startY),
        };
        break;
      default: {
        let left = s.x;
        let top = s.y;
        let right = s.x + s.width;
        let bottom = s.y + s.height;
        if (state.mode.includes('w')) left = clamp(Math.min(left + dx, right - MIN));
        if (state.mode.includes('e')) right = clamp(Math.max(right + dx, left + MIN));
        if (state.mode.includes('n')) top = clamp(Math.min(top + dy, bottom - MIN));
        if (state.mode.includes('s')) bottom = clamp(Math.max(bottom + dy, top + MIN));
        next = { x: left, y: top, width: right - left, height: bottom - top };
      }
    }
    setCrop(next);
  };

  const end = () => {
    if (drag.current?.mode === 'new' && (crop.width < MIN || crop.height < MIN)) {
      setCrop(drag.current.start.width ? drag.current.start : { x: 0, y: 0, width: 1, height: 1 });
    }
    drag.current = null;
  };

  const rotate = async (delta: 90 | -90) => {
    setSaving(true);
    try {
      const rotation = (((photo.rotation + delta) % 360) + 360) % 360;
      await api.updatePhoto(draft.id, photo.id, { rotation: rotation as DraftPhoto['rotation'] });
      setCrop({ x: 0, y: 0, width: 1, height: 1 });
      setLoaded(false);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const save = async (value: CropBox | null) => {
    setSaving(true);
    try {
      await api.updatePhoto(draft.id, photo.id, { crop: value });
      onClose();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handles: Array<{ mode: Mode; left: number; top: number }> = [
    { mode: 'nw', left: crop.x, top: crop.y },
    { mode: 'ne', left: crop.x + crop.width, top: crop.y },
    { mode: 'sw', left: crop.x, top: crop.y + crop.height },
    { mode: 'se', left: crop.x + crop.width, top: crop.y + crop.height },
  ];
  const pct = (value: number) => `${value * 100}%`;

  return createPortal(
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col">
      <div className="flex items-center gap-2 p-2 text-white">
        <span className="font-semibold">Foto {photo.label}</span>
        <button type="button" className="btn btn-sm btn-ghost text-white" disabled={saving} onClick={() => rotate(-90)}>
          ⟲
        </button>
        <button type="button" className="btn btn-sm btn-ghost text-white" disabled={saving} onClick={() => rotate(90)}>
          ⟳
        </button>
        <button type="button" className="btn btn-sm btn-ghost text-white ml-auto" onClick={onClose} aria-label="Chiudi">
          ✕
        </button>
      </div>

      <div className="flex-1 min-h-0 flex items-center justify-center p-4 select-none">
        <div
          ref={areaRef}
          className="relative max-h-full max-w-full touch-none"
          onPointerDown={begin('new')}
          onPointerMove={moveTo}
          onPointerUp={end}
          onPointerCancel={end}
        >
          <img
            src={photoUrl(draft, { ...photo, crop: null }, 'full')}
            alt={photo.label}
            className="block max-h-[calc(100dvh-9rem)] max-w-full pointer-events-none"
            draggable={false}
            onLoad={() => setLoaded(true)}
          />
          {!loaded && <span className="loading loading-spinner absolute inset-0 m-auto text-white" />}
          {loaded && (
            <>
              <div
                className="absolute border-2 border-white cursor-move"
                style={{
                  left: pct(crop.x),
                  top: pct(crop.y),
                  width: pct(crop.width),
                  height: pct(crop.height),
                  boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)',
                }}
                onPointerDown={begin('move')}
              />
              {handles.map((handle) => (
                <div
                  key={handle.mode}
                  className="crop-handle"
                  style={{ left: pct(handle.left), top: pct(handle.top) }}
                  onPointerDown={begin(handle.mode)}
                />
              ))}
            </>
          )}
        </div>
      </div>

      <div className="flex gap-2 p-3 justify-end bg-black/60">
        <button type="button" className="btn btn-sm btn-ghost text-white" disabled={saving} onClick={() => save(null)}>
          Nessun ritaglio
        </button>
        <button type="button" className="btn btn-sm btn-primary" disabled={saving || !loaded} onClick={() => save(crop)}>
          Salva ritaglio
        </button>
      </div>
    </div>,
    document.body
  );
}
