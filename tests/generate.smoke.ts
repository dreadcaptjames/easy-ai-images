import { readFile, stat } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { App } from '../src/core/app'
import { isInstalled } from '../src/core/installer'
import { ensureEngine, ensureStarter, make, makeApp } from './harness'

// Installs the real engine, downloads a real model, makes a real picture: the whole promise of the app.
let app: App
beforeAll(async () => { app = await makeApp() })
afterAll(async () => { await app.stop() })

it('installs and starts the engine', async () => {
  await ensureEngine(app)
  expect(await isInstalled(app.dirs.engine)).toBe(true)
})

it('downloads a model and makes a picture with it', async () => {
  const model = await ensureStarter(app, 'sd15')
  expect(model).toMatchObject({ kind: 'checkpoint', family: 'sd15', usable: true })
  const job = await make(app, model, { width: 384, height: 384, steps: 6, count: 2 })
  expect(job.results).toHaveLength(2)
  const png = await readFile(job.results[0].path)
  expect(png.subarray(1, 4).toString()).toBe('PNG')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([384, 384])
  // A blank picture compresses to almost nothing.
  expect((await stat(job.results[0].path)).size).toBeGreaterThan(40_000)
  console.log(job.results.map((r) => r.path))
})

it('starts from an existing picture', async () => {
  const model = await ensureStarter(app, 'sd15')
  const start = await app.useAsStartImage(app.gallery()[0].id)
  const job = await make(app, model, { width: 384, height: 384, steps: 8, startImage: start.name, strength: 0.5, prompt: 'a white wolf in fresh snow' })
  expect(job.results).toHaveLength(1)
  console.log(job.results[0].path)
})

it('stops when asked', async () => {
  const model = await ensureStarter(app, 'sd15')
  const making = make(app, model, { steps: 100, width: 384, height: 384 })
  setTimeout(() => app.cancelJob(app.state().jobs.find((j) => j.status === 'running')!.id), 5000)
  await expect(making).rejects.toThrow()
  expect(app.state().jobs.some((j) => j.status === 'cancelled')).toBe(true)
})

it('explains a crash and gets going again by itself', async () => {
  await ensureEngine(app)
  const model = await ensureStarter(app, 'sd15')
  const doomed = make(app, model, { steps: 100, width: 384, height: 384 })
  setTimeout(() => (app as unknown as { engine: { child: { kill(signal: string): void } } }).engine.child.kill('SIGKILL'), 4000)
  await expect(doomed).rejects.toThrow(process.platform === 'win32' ? /engine/i : /ran out of memory/)
  const job = await make(app, model, { steps: 2, width: 256, height: 256 })
  expect(job.results).toHaveLength(1)
})
