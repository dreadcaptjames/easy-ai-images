import { expect, it } from 'vitest'
import { FAMILIES } from '../src/core/families'
import { familyFromLabel, identify } from '../src/core/identify'
import { readRemoteHeader } from '../src/core/safetensors'
import { BASE_MODELS, civitaiDetails, searchCivitai } from '../src/core/sources/civitai'
import type { FamilyId, RemoteFile } from '../src/shared/types'
import { makeApp, until } from './harness'

// Talks to the real site, to notice when its answers change shape.
// Civitai no longer lists Stable Diffusion 3 models; Hugging Face still has them.
const families = (Object.keys(FAMILIES) as FamilyId[]).filter((id) => id !== 'sd3')

it('uses only labels the site knows, and reads them back the same way', async () => {
  const { BaseModel } = await (await fetch('https://civitai.com/api/v1/enums')).json() as { BaseModel: string[] }
  for (const family of families) for (const label of BASE_MODELS[family]) {
    expect(BaseModel, label).toContain(label)
    expect(familyFromLabel(label), label).toBe(family)
  }
}, 60_000)

it.each(families)('finds models for %s', async (family) => {
  const page = await searchCivitai(fetch, { site: 'civitai', text: '', type: 'model', sort: 'popular', family }, '', false)
  console.log(family, page.hits.length, page.hits.slice(0, 3).map((h) => `${h.title} [${h.baseModel}]`))
  expect(page.hits.length).toBeGreaterThan(0)
}, 60_000)

it('searches by name, pages, and never shows mature pictures unless asked', async () => {
  const query = { site: 'civitai', text: 'realistic', type: 'model', sort: 'popular' } as const
  const first = await searchCivitai(fetch, query, '', false)
  const second = await searchCivitai(fetch, { ...query, cursor: first.cursor }, '', false)
  expect(second.hits.length).toBeGreaterThan(0)
  expect(second.hits[0].id).not.toBe(first.hits[0].id)
  expect([...first.hits, ...second.hits].some((h) => h.mature)).toBe(false)
  const picture = await fetch(first.hits.find((h) => h.previewUrl && !h.previewIsVideo)!.previewUrl!)
  expect(picture.headers.get('content-type')).toMatch(/^image\//)
  expect((await picture.arrayBuffer()).byteLength).toBeLessThan(1_000_000)
}, 60_000)

it('lists files and can look inside them before downloading', async () => {
  const page = await searchCivitai(fetch, { site: 'civitai', text: '', type: 'lora', sort: 'popular', family: 'sdxl' }, '', false)
  let looked = 0
  let open: RemoteFile | undefined
  let locked: RemoteFile | undefined
  for (const hit of page.hits.slice(0, 5)) {
    const { files } = await civitaiDetails(fetch, hit, '', false)
    expect(files.length).toBeGreaterThan(0)
    expect(files[0].sha256).toMatch(/^[0-9a-f]{64}$/)
    const info = await readRemoteHeader(fetch, files[0].url, {}).then((h) => identify(h, files[0].filename), (e: Error) => e.message)
    if (typeof info !== 'string' && files[0].size < 300e6) open ??= files[0]
    if (typeof info === 'string' && info.includes('401')) locked ??= files[0]
    console.log(files[0].filename, files[0].baseModel, files[0].size, info)
    if (typeof info !== 'string') { looked++; expect(info.kind).toBe('lora') }
  }
  console.log(`${looked} of 5 readable without a key`)

  // Now for real, through the app: one that is free for all, and one that wants a key.
  const app = await makeApp()
  try {
    for (const file of [open, locked]) if (file) app.download(file)
    const find = (file?: RemoteFile) => app.downloads.list().find((d) => d.file.key === file?.key)
    await until('Civitai downloads settled', () => [open, locked].every((file) => !file || ['done', 'error'].includes(find(file)!.status)))
    expect(find(open)?.error).toBeUndefined()
    const lora = app.library.list().find((m) => m.title === open?.title)
    expect(lora).toMatchObject({ kind: 'lora', family: 'sdxl', baseModel: open?.baseModel })
    if (locked) expect(find(locked)).toMatchObject({ status: 'error', needsToken: 'civitai' })
    console.log(lora?.path, find(locked)?.error)
  } finally {
    for (const item of [...app.downloads.list()]) await app.downloads.remove(item.id)
    await app.stop()
  }
}, 180_000)
