import { open } from 'node:fs/promises'
import type { Fetch } from './util'

export type TensorShapes = Map<string, number[]>

const MAX_HEADER = 64 * 1024 * 1024

export function parseHeader(json: string): TensorShapes {
  const shapes: TensorShapes = new Map()
  for (const [name, entry] of Object.entries(JSON.parse(json) as Record<string, { shape?: number[] }>)) {
    if (name !== '__metadata__' && Array.isArray(entry.shape)) shapes.set(name, entry.shape)
  }
  return shapes
}

function headerLength(first8: Buffer): number {
  if (first8.length < 8) throw new Error('Not a safetensors file')
  const length = first8.readBigUInt64LE(0)
  if (length < 2n || length > BigInt(MAX_HEADER)) throw new Error('Not a safetensors file')
  return Number(length)
}

export async function readLocalHeader(path: string): Promise<TensorShapes> {
  const file = await open(path)
  try {
    const first = Buffer.alloc(8)
    const { bytesRead } = await file.read(first, 0, 8, 0)
    const length = headerLength(first.subarray(0, bytesRead))
    const header = Buffer.alloc(length)
    const body = await file.read(header, 0, length, 8)
    if (body.bytesRead < length) throw new Error('File is cut short')
    return parseHeader(header.toString('utf8'))
  } finally {
    await file.close()
  }
}

/** Reads only the header of a file on the web, so a 20 GB model can be identified in under a second. */
export async function readRemoteHeader(fetch: Fetch, url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<TensorShapes> {
  const range = async (from: number, to: number) => {
    const response = await fetch(url, { headers: { ...headers, Range: `bytes=${from}-${to}` }, signal })
    if (response.status !== 206) {
      await response.body?.cancel()
      throw new Error(`Could not look inside the file (HTTP ${response.status})`)
    }
    return Buffer.from(await response.arrayBuffer())
  }
  const length = headerLength(await range(0, 7))
  return parseHeader((await range(8, 7 + length)).toString('utf8'))
}
