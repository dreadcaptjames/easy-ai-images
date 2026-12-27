import { describe, expect, it } from 'vitest'
import { detectionTiles, faceRegion, mergeFaces, type Box } from '../src/core/faces'
import { parseBoxes } from '../src/core/app'

const box = (x: number, y: number, size: number, score = 0.9): Box => ({ x, y, width: size, height: size, score })

describe('faces', () => {
  it('looks closer at big pictures only', () => {
    expect(detectionTiles(400, 800)).toHaveLength(1)
    const tiles = detectionTiles(1000, 1000)
    expect(tiles).toHaveLength(5)
    expect(tiles.every((t) => t.x + t.width <= 1000 && t.y + t.height <= 1000)).toBe(true)
  })
  it('counts a face seen in several tiles once, and drops halves of faces', () => {
    const tiles = detectionTiles(1000, 1000)
    // Seen whole in the full picture and in the top left tile (starts at 0,0); cut off by the top right tile's left edge (400).
    const found = [[box(380, 100, 80)], [box(382, 101, 78, 0.95)], [box(0, 100, 60)], [], []]
    expect(mergeFaces(tiles, found, 1000, 1000)).toEqual([{ x: 382, y: 101, width: 78, height: 78, score: 0.95 }])
  })
  it('finds a small face only a tile could see, in the right place', () => {
    const faces = mergeFaces(detectionTiles(1000, 1000), [[], [], [], [], [box(300, 300, 40)]], 1000, 1000)
    expect(faces).toMatchObject([{ x: 700, y: 700 }])
  })
  it('keeps the area to redraw inside the picture', () => {
    for (const face of [box(0, 0, 100), box(920, 880, 80), box(400, 400, 100)]) {
      const { x, y, size } = faceRegion(face, 1000, 960)
      expect(x >= 0 && y >= 0 && x + size <= 1000 && y + size <= 960).toBe(true)
      expect(size).toBeGreaterThan(face.width)
    }
    expect(faceRegion(box(0, 0, 500), 512, 640).size).toBe(512)
  })
  it("reads the detector's answer", () => {
    expect(parseBoxes('[[{"x":1,"y":2,"width":3,"height":4,"label":"face","score":0.8}]]')).toHaveLength(1)
    expect(parseBoxes('[[]]')).toEqual([])
    expect(parseBoxes(undefined)).toEqual([])
  })
})
