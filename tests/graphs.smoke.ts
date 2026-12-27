import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Engine } from '../src/core/engine'
import { FAMILIES, HELPERS, helperIds } from '../src/core/families'
import { enginePaths } from '../src/core/installer'
import { buildFaceFix, buildFaceSearch, buildUpscale, buildWorkflow } from '../src/core/workflows'
import type { GenRequest, ModelInfo } from '../src/shared/types'
import { DATA } from './harness'

// Asks the real engine to check every kind of workflow we can build, without needing the real models.
let engine: Engine
beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'graphs-'))
  const names = ['model.safetensors', 'partner.safetensors', 'addon.safetensors', ...Object.values(HELPERS).map((h) => h.file.split('/').pop()!)]
  for (const name of names) await writeFile(join(dir, name), '')
  const input = join(dir, 'input')
  engine = new Engine({
    paths: enginePaths(join(DATA, 'data', 'engine')), folders: { base: join(dir, 'base'), models: join(dir, 'models'), output: join(dir, 'output'), input },
    extraModelDirs: [dir], cpu: true, embedSettings: true, onExit: () => {}
  })
  await engine.start()
  await writeFile(join(input, 'start.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
})
afterAll(() => engine.stop())

const bare = { kind: 'diffusion_model' } as const
const full = { kind: 'checkpoint', hasTextEncoder: true, hasVae: true } as const
const CASES: [name: string, info: ModelInfo, extra?: Partial<GenRequest>][] = [
  ...(['sd15', 'sd2', 'sdxl', 'sd3', 'flux1'] as const).map((family): [string, ModelInfo] => [`${family} checkpoint`, { ...full, family }]),
  ...(['sd15', 'sdxl', 'chroma', 'zimage', 'krea2', 'qwen'] as const).map((family): [string, ModelInfo] => [`${family} alone`, { ...bare, family }]),
  ['sd3 without text', { ...full, hasTextEncoder: false, family: 'sd3' }],
  ['flux1 dev', { ...bare, family: 'flux1', variant: 'dev' }], ['flux1 schnell', { ...bare, family: 'flux1', variant: 'schnell' }],
  ...(['4b', '9b', 'dev'] as const).map((variant): [string, ModelInfo] => [`flux2 ${variant}`, { ...bare, family: 'flux2', variant }]),
  ['flux2 edit', { ...bare, family: 'flux2', variant: '4b' }, { startImage: 'start.png', imageMode: 'edit' }],
  ['flux2 remix', { ...bare, family: 'flux2', variant: '4b' }, { startImage: 'start.png', strength: 0.5 }],
  ['zimage remix', { ...bare, family: 'zimage' }, { startImage: 'start.png', count: 2 }],
  ['wan21 text', { ...bare, family: 'wan21', variant: 't2v-14b' }], ['wan21 picture', { ...bare, family: 'wan21', variant: 'i2v' }, { startImage: 'start.png' }],
  ['wan22 5b text', { ...bare, family: 'wan22-5b', variant: 'ti2v' }], ['wan22 5b picture', { ...bare, family: 'wan22-5b', variant: 'ti2v' }, { startImage: 'start.png' }],
  ['wan22 14b text', { ...bare, family: 'wan22-14b', variant: 't2v-high' }], ['wan22 14b picture', { ...bare, family: 'wan22-14b', variant: 'i2v-high' }, { startImage: 'start.png' }]
]

it.each(CASES)('the engine accepts: %s', async (_name, info, extra) => {
  const defaults = FAMILIES[info.family!].defaults(info)
  const request: GenRequest = { modelId: '', prompt: 'x', negative: 'y', width: 512, height: 512, count: 1, seed: 1, loras: [], seconds: 2, ...defaults, ...extra }
  const graph = buildWorkflow(request, {
    info, model: 'model.safetensors', partner: info.family === 'wan22-14b' ? 'partner.safetensors' : undefined,
    helpers: Object.fromEntries(helperIds(info).map((id) => [id, HELPERS[id].file.split('/').pop()!])),
    loras: [{ name: 'addon.safetensors', strength: 0.8 }], startImage: request.startImage, outputPrefix: 'test/x'
  })
  const reply = await fetch(`${engine.url}/api/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph }) })
  const body = await reply.json() as { error?: unknown; node_errors?: object }
  expect(body.node_errors ?? {}, JSON.stringify(body)).toEqual({})
  expect(reply.status).toBe(200)
})

const accepted = async (graph: object) => {
  const reply = await fetch(`${engine.url}/api/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph }) })
  const text = await reply.text()
  expect(reply.status, text).toBe(200)
  expect(JSON.parse(text).node_errors ?? {}).toEqual({})
}
const nameOf = (id: string) => HELPERS[id].file.split('/').pop()!

it('the engine accepts: picture tools', async () => {
  await accepted(buildUpscale('start.png', nameOf('upscaler'), 2, 'test/x'))
  await accepted(buildFaceSearch('start.png', nameOf('face-finder'), 1024, 1024).graph)
})

it.each(CASES.filter(([, info, extra]) => FAMILIES[info.family!].media === 'image' && !extra))('the engine accepts: fixing faces with %s', async (_name, info) => {
  const request: GenRequest = { modelId: '', prompt: 'x', negative: 'y', width: 512, height: 512, count: 1, seed: 1, loras: [], ...FAMILIES[info.family!].defaults(info) }
  await accepted(buildFaceFix(request, { info, model: 'model.safetensors', helpers: Object.fromEntries(helperIds(info).map((id) => [id, nameOf(id)])), loras: [], outputPrefix: 'test/x' }, 'start.png', [{ x: 0, y: 0, size: 64 }, { x: 9, y: 9, size: 90 }], 512, 0.4))
})
