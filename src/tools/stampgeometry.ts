import type { Point } from '../core/util';

/** Match the pixel under the target pointer to the pixel picked at the source. */
export function stampOffset(source: Point, target: Point): Point {
  return { x: Math.floor(source.x) - Math.floor(target.x), y: Math.floor(source.y) - Math.floor(target.y) };
}
