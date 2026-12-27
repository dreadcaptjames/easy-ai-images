import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { App } from '../src/core/app'
import type { GenRequest, Job, LibraryModel } from '../src/shared/types'

const root = join(import.meta.dirname, '..')
export const DATA = process.env.EASYAI_TEST_DATA ?? join(root, 'test-data')

/** The whole app without its window. */
export async function makeApp(): Promise<App> {
  await mkdir(DATA, { recursive: true })
  const app = new App({
    version: 'test', configDir: join(DATA, 'config'), defaultDataDir: join(DATA, 'data'), fetch,
    uv: join(root, 'vendor', 'uv', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'uv.exe' : 'uv'),
    secrets: { available: false, lock: (t) => t, unlock: (t) => t }, emit: () => {},
    torchArgs: process.env.EASYAI_TORCH_ARGS?.split(' ')
  })
  current = app
  await app.start()
  if (process.env.EASYAI_ENGINE_OPTIONS !== undefined) await app.updateSettings({ engineOptions: process.env.EASYAI_ENGINE_OPTIONS })
  return app
}

let current: App | undefined

/** Waits, but not forever, and says what was going on when it gives up. */
export async function until(what: string, check: () => boolean | Promise<boolean>, minutes = 15): Promise<void> {
  const deadline = Date.now() + minutes * 60_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Gave up waiting for: ${what}\n${JSON.stringify(current?.state().engine)}\n${JSON.stringify(current?.state().jobs.map((j) => [j.status, j.stage, j.progress]))}\n${current?.engineLog().slice(-4000)}`)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${what}`)
}

export async function ensureEngine(app: App): Promise<void> {
  if (app.engineState.phase === 'not-installed') await app.installEngine()
  await until('engine settled', () => app.engineState.phase !== 'starting' && app.engineState.phase !== 'stopped')
  if (app.engineState.phase !== 'ready') throw new Error(`${JSON.stringify(app.engineState)}\n${app.engineLog().slice(-3000)}`)
}

export async function ensureStarter(app: App, id: string): Promise<LibraryModel> {
  const filename = (await import('../src/core/starters')).STARTERS.find((s) => s.id === id)!.file.split('/').pop()!
  const find = () => app.library.list().find((m) => m.filename === filename)
  if (!find()?.usable) app.installStarter(id)
  await until(`${id} downloaded`, () => {
    const failed = app.downloads.list().find((d) => d.status === 'error')
    if (failed) throw new Error(`${failed.file.filename}: ${failed.error}`)
    return Boolean(find()?.usable)
  })
  return find()!
}

export async function make(app: App, model: LibraryModel, patch: Partial<GenRequest> = {}): Promise<Job> {
  const d = model.defaults!
  app.generate({
    modelId: model.id, prompt: 'a red fox sitting in fresh snow, morning light', negative: '', width: 512, height: 512, count: 1, steps: d.steps, cfg: d.cfg,
    sampler: d.sampler, scheduler: d.scheduler, seed: 7, loras: [], ...patch
  })
  return settle(app, model.title)
}

/** Waits for the newest job. */
export async function settle(app: App, title: string): Promise<Job> {
  const job = app.state().jobs.filter((j) => j.status === 'waiting' || j.status === 'running').at(-1)!
  await until(`${title} finished`, () => !['waiting', 'running'].includes(job.status))
  if (job.status !== 'done') throw new Error(`${job.error}\n${job.errorDetail}`)
  return job
}
