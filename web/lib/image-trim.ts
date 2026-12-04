/**
 * Pure transparent-border trimmer for uploaded marks.
 *
 * Zero DOM / external dependencies so Node unit tests can import it.
 */

export interface TrimBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function computeTrimBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { alphaThreshold?: number; padding?: number },
): TrimBounds | null {
  const alphaThreshold = options?.alphaThreshold ?? 8;
  const padding = options?.padding ?? 2;

  if (width <= 0 || height <= 0) return null;
  if (rgba.length < width * height * 4) return null;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = rgba[(y * width + x) * 4 + 3] ?? 0;
      if (alpha > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX === -1) return null;

  const expandedMinX = Math.max(0, minX - padding);
  const expandedMinY = Math.max(0, minY - padding);
  const expandedMaxX = Math.min(width - 1, maxX + padding);
  const expandedMaxY = Math.min(height - 1, maxY + padding);

  const outWidth = expandedMaxX - expandedMinX + 1;
  const outHeight = expandedMaxY - expandedMinY + 1;

  if (
    expandedMinX === 0 &&
    expandedMinY === 0 &&
    outWidth === width &&
    outHeight === height
  ) {
    return null;
  }

  return { x: expandedMinX, y: expandedMinY, width: outWidth, height: outHeight };
}
