/** How many screen pixels of the picture stay in sight, at least, however far it is moved (see panLimits). */
export const PAN_KEEP = 64;

export interface PanRange { min: number; max: number }

/**
 * How far the picture can be moved in the view: the range of its left and top edges on the screen (`min === max`
 * where it cannot be moved).
 *
 * One rule for every picture: once it can be moved, it goes past any edge of the view until only a strip of PAN_KEEP
 * screen pixels of it is left in sight (all of it along a side shorter than that), so it is never lost while the
 * rest of the view is free to work at its far edge or corner. It can be moved as soon as it does not fit entirely in
 * the view (along either side); one that fits entirely stays centred, unless Settings → Workspace scrolling
 * (`overscroll`) lets it be moved too.
 *
 * `view`: the part of the view where the picture is visible (the rulers cover a band at the top and left);
 * `w`, `h`: the picture's size on the screen.
 */
export function panLimits(view: { x: number; y: number; w: number; h: number }, w: number, h: number, overscroll: boolean): { x: PanRange; y: PanRange } {
  const movable = overscroll || w > view.w || h > view.h;
  return { x: axis(view.x, view.w, w, movable), y: axis(view.y, view.h, h, movable) };
}

function axis(start: number, size: number, len: number, movable: boolean): PanRange {
  if (!movable) {
    const c = start + (size - len) / 2;
    return { min: c, max: c };
  }
  const k = Math.max(0, Math.min(PAN_KEEP, len, size));
  return { min: start + k - len, max: start + size - k };
}
