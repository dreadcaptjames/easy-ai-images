import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, posix } from 'node:path'

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export const newId = () => randomBytes(8).toString('hex')
export const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)
export function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  // Node hides the useful part of a network error one level down.
  const { cause } = error
  return cause instanceof Error && cause.message ? `${error.message}: ${cause.message}` : error.message
}

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

/** Writes through a temporary file so a crash can't leave half a file behind. */
export async function writeJson(path: string, value: unknown, mode?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${newId()}.tmp`
  await writeFile(temp, JSON.stringify(value, null, 2), { mode })
  await rename(temp, path)
}

/** Turns a name from a website into one that is safe on both Windows and Linux. */
export function safeFilename(name: string): string {
  // Windows' own basename would mistake "a:b" for a drive letter.
  const last = posix.basename(name.replace(/\\/g, '/'))
  // eslint-disable-next-line no-control-regex
  let clean = last.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) clean = `_${clean}`
  if (clean.length > 150) {
    const dot = clean.lastIndexOf('.')
    const extension = dot > 0 && clean.length - dot <= 13 ? clean.slice(dot) : ''
    clean = clean.slice(0, 150 - extension.length) + extension
  }
  return clean || 'file'
}

export function plainText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
