import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Downloads } from '../src/core/downloads'
import type { DownloadItem, RemoteFile } from '../src/shared/types'

const body = randomBytes(300_000)
const sha256 = createHash('sha256').update(body).digest('hex')
let dir: string
let server: Server
let base: string
let handler: (req: IncomingMessage, res: ServerResponse) => void
let done: string[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dl-'))
  done = []
  server = createServer((req, res) => handler(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterEach(async () => {
  for (const downloads of made.splice(0)) await downloads.shutdown()
  server.closeAllConnections()
  server.close()
  await rm(dir, { recursive: true, force: true })
})

const file = (patch: Partial<RemoteFile> = {}): RemoteFile => ({
  site: 'huggingface', key: 'k', url: `${base}/f`, filename: 'f.safetensors', label: '', size: body.length, sha256, unsafeFormat: false,
  declaredKind: 'checkpoint', triggerWords: [], title: 'F', pageUrl: '', ...patch
})
const made: Downloads[] = []
const make = (token = '') => {
  const downloads = new Downloads(dir, {
  fetch, token: () => token, changed: () => {},
  finished: async (item: DownloadItem, path) => { await rename(path, join(dir, item.file.filename)); done.push(item.id) }
}, () => 5)
  made.push(downloads)
  return downloads
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  expect(check()).toBe(true)
}
const serve = (req: IncomingMessage, res: ServerResponse, upTo = body.length) => {
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
  res.writeHead(from ? 206 : 200, { 'content-length': body.length - from })
  res.write(body.subarray(from, upTo), () => (upTo < body.length ? setTimeout(() => res.destroy(), 50) : res.end()))
}

it('picks up where a dropped connection left off', async () => {
  const ranges: (string | undefined)[] = []
  handler = (req, res) => { ranges.push(req.headers.range); serve(req, res, ranges.length === 1 ? 100_000 : undefined) }
  const item = make().add(file())
  await until(() => item.status === 'done')
  expect(ranges).toHaveLength(2)
  expect(ranges[1]).toMatch(/^bytes=[1-9]/)
  expect(await readFile(join(dir, 'f.safetensors'))).toEqual(body)
})

it('rejects a file whose checksum is wrong', async () => {
  handler = (req, res) => serve(req, res)
  const item = make().add(file({ sha256: 'f'.repeat(64) }))
  await until(() => item.status === 'error')
  expect(item.error).toMatch(/damaged/)
  expect(done).toEqual([])
})

it('asks for a key instead of saving a sign-in page', async () => {
  handler = (_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>log in</html>') }
  const item = make().add(file({ site: 'civitai' }))
  await until(() => item.status === 'error')
  expect(item.needsToken).toBe('civitai')
})

it('does not pass the key on to another server', async () => {
  let leaked: string | undefined = 'unset'
  const storage = createServer((req, res) => { leaked = req.headers.authorization; serve(req, res) })
  await new Promise<void>((resolve) => storage.listen(0, '127.0.0.1', resolve))
  const seen: (string | undefined)[] = []
  handler = (req, res) => { seen.push(req.headers.authorization); res.writeHead(302, { location: `http://127.0.0.1:${(storage.address() as { port: number }).port}/x` }); res.end() }
  const item = make('secret').add(file())
  await until(() => item.status === 'done')
  storage.close()
  expect(seen[0]).toBe('Bearer secret')
  expect(leaked).toBeUndefined()
})

it('lets urgent files past big ones', async () => {
  handler = (req, res) => {
    if (req.url === '/small') return serve(req, res)
    res.writeHead(200, { 'content-length': body.length })
    res.write(body.subarray(0, 1000))
  }
  const downloads = make()
  for (const key of ['a', 'b', 'c']) downloads.add(file({ key }))
  const small = downloads.add(file({ key: 'small', url: `${base}/small` }), undefined, true)
  await until(() => small.status === 'done')
  expect(downloads.list().map((d) => d.status)).toEqual(['downloading', 'downloading', 'queued', 'done'])
  await downloads.shutdown()
})

it('pauses, survives a restart, and resumes', async () => {
  let slow = true
  handler = (req, res) => {
    if (!slow) return serve(req, res)
    res.writeHead(200, { 'content-length': body.length })
    res.write(body.subarray(0, 50_000))
  }
  const first = make()
  const item = first.add(file())
  await until(() => item.received >= 50_000)
  first.pause(item.id)
  await first.shutdown()
  slow = false
  const second = make()
  await second.load()
  expect(second.list()[0].status).toBe('paused')
  second.resume(item.id)
  await until(() => second.list()[0].status === 'done')
  expect(await readFile(join(dir, 'f.safetensors'))).toEqual(body)
})
