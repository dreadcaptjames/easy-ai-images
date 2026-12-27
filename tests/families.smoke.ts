import { afterAll, beforeAll, expect, it } from 'vitest'
import type { App } from '../src/core/app'
import { ensureEngine, ensureStarter, make, makeApp } from './harness'

// Real pictures and video from the bigger starter models. Downloads about 30 GB and wants 16 GB of memory.
let app: App
beforeAll(async () => { app = await makeApp(); await ensureEngine(app) })
afterAll(async () => { await app.stop() })

it('Z-Image Turbo', async () => {
  const job = await make(app, await ensureStarter(app, 'z-image-turbo'), { steps: 4, prompt: 'photo of a wooden shop sign that says "EASY", sunny street' })
  console.log(job.results[0].path)
  expect(job.results).toHaveLength(1)
})
it('Flux.2 Klein makes and then edits', async () => {
  const model = await ensureStarter(app, 'flux2-klein')
  const first = await make(app, model, { width: 384, height: 384, prompt: 'photo of a small blue car parked by a hedge' })
  const start = await app.useAsStartImage(first.results[0].id)
  const edited = await make(app, model, { width: 384, height: 384, prompt: 'make the car red', startImage: start.name, imageMode: 'edit' })
  const remixed = await make(app, model, { width: 384, height: 384, prompt: 'watercolor painting of a small blue car', startImage: start.name, strength: 0.7 })
  console.log(first.results[0].path, edited.results[0].path, remixed.results[0].path)
})
it('Wan 2.1 Small makes a video', async () => {
  const model = await ensureStarter(app, 'wan21-small')
  const job = await make(app, model, { width: 480, height: 288, steps: 20, seconds: 0.5 })
  console.log(job.results[0].path)
  expect(job.results[0]).toMatchObject({ media: 'video' })
  expect(job.results[0].path).toMatch(/\.mp4$/)
})
