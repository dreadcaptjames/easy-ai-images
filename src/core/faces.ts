/** Arithmetic for finding faces and deciding which part of the picture to redraw. */
export interface Box { x: number; y: number; width: number; height: number; score: number }
export interface Region { x: number; y: number; size: number }
export interface Tile { x: number; y: number; width: number; height: number }

/**
 * The detector shrinks whatever it is given to a thumbnail, so small faces in a big picture vanish.
 * Those are the very ones that need help: look at the whole picture, then at four overlapping parts.
 */
export function detectionTiles(width: number, height: number): Tile[] {
  const whole = { x: 0, y: 0, width, height }
  if (Math.min(width, height) < 512) return [whole]
  const w = Math.round(width * 0.6)
  const h = Math.round(height * 0.6)
  return [whole, ...[0, height - h].flatMap((y) => [0, width - w].map((x) => ({ x, y, width: w, height: h })))]
}

/** Puts the finds of every tile into one list, each face once. */
export function mergeFaces(tiles: Tile[], found: Box[][], width: number, height: number): Box[] {
  const all = tiles.flatMap((tile, i) => (found[i] ?? []).filter((box) => {
    // A face cut by the inner edge of a tile is only part of a face; the neighbouring tile has all of it.
    const cut = 2
    return !((tile.x > 0 && box.x < cut) || (tile.y > 0 && box.y < cut)
      || (tile.x + tile.width < width && box.x + box.width > tile.width - cut) || (tile.y + tile.height < height && box.y + box.height > tile.height - cut))
  }).map((box) => ({ ...box, x: box.x + tile.x, y: box.y + tile.y })))
  const kept: Box[] = []
  for (const box of all.sort((a, b) => b.score - a.score)) if (!kept.some((other) => overlap(box, other) > 0.35)) kept.push(box)
  return kept
}

/** Shared area as a part of the smaller box, so a small box inside a big one counts as the same face. */
function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w <= 0 || h <= 0 ? 0 : (w * h) / Math.min(a.width * a.height, b.width * b.height)
}

/** A square around the face with room for hair and chin, kept inside the picture. */
export function faceRegion(face: Box, width: number, height: number): Region {
  const size = Math.min(width, height, Math.max(32, Math.round(Math.max(face.width, face.height) * 1.8)))
  const place = (start: number, length: number, limit: number) => Math.round(Math.min(limit - size, Math.max(0, start + length / 2 - size / 2)))
  return { x: place(face.x, face.width, width), y: place(face.y, face.height, height), size }
}
