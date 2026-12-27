import { describe, expect, it } from 'vitest'
import { checkRemote } from '../src/core/app'
import { decodePreview } from '../src/core/engine'
import { isLegacyNvidia, parseNvidiaSmi, pickGpu } from '../src/core/hardware'
import { torchArgs } from '../src/core/installer'
import { isInside } from '../src/core/library'
import { civitaiDetails, searchCivitai } from '../src/core/sources/civitai'
import { isSingleFile, kindFromPath } from '../src/core/sources/huggingface'
import { plainText, safeFilename } from '../src/core/util'
import type { RemoteFile, SearchHit } from '../src/shared/types'

describe('names and paths', () => {
  it('makes website file names safe', () => {
    expect(safeFilename('../../evil.safetensors')).toBe('evil.safetensors')
    expect(safeFilename('..\\..\\evil.safetensors')).toBe('evil.safetensors')
    expect(safeFilename('a:b*c?.safetensors')).toBe('a_b_c_.safetensors')
    expect(safeFilename('CON.safetensors')).toBe('_CON.safetensors')
    expect(safeFilename(`${'x'.repeat(300)}.safetensors`)).toMatch(/^x{138}\.safetensors$/)
  })
  it('knows what is inside a folder', () => {
    expect(isInside('/a/b', '/a/b/c.png')).toBe(true)
    expect(isInside('/a/b', '/a/bc/d.png')).toBe(false)
    expect(isInside('/a/b', '/a/b/../x')).toBe(false)
  })
  it('strips markup from descriptions', () => {
    expect(plainText('<p>Hi <b>there</b></p><script>bad()</script>&amp;lt;')).toBe('Hi there\n&lt;')
  })
  it('only downloads from the known sites', () => {
    const file = (url: string) => ({ site: 'civitai', url }) as RemoteFile
    expect(() => checkRemote(file('https://civitai.com/api/download/models/1'))).not.toThrow()
    expect(() => checkRemote(file('https://civitai.com.evil.io/x'))).toThrow()
    expect(() => checkRemote(file('http://civitai.com/x'))).toThrow()
  })
})

describe('hardware', () => {
  it('reads nvidia-smi and picks the biggest card', () => {
    expect(parseNvidiaSmi('NVIDIA GeForce GTX 1050, 4096\nNVIDIA GeForce RTX 4070, 12282\n')).toEqual({ gpuName: 'NVIDIA GeForce RTX 4070', vramGb: 12 })
    expect(parseNvidiaSmi('garbage')).toBeUndefined()
  })
  it('sends older cards to an older PyTorch', () => {
    expect(['NVIDIA GeForce GTX 1080 Ti', 'NVIDIA GeForce GTX 970'].every(isLegacyNvidia)).toBe(true)
    expect(['NVIDIA GeForce GTX 1660', 'NVIDIA GeForce RTX 3060', 'NVIDIA GeForce RTX 5090'].some(isLegacyNvidia)).toBe(false)
    expect(torchArgs('nvidia-legacy', 'win32')).toContain('https://download.pytorch.org/whl/cu126')
    expect(torchArgs('amd', 'win32')).not.toEqual(torchArgs('amd', 'linux'))
  })
  it('ignores graphics built into the processor', () => {
    expect(pickGpu([{ name: 'AMD Radeon(TM) Graphics', bytes: 512 * 1024 ** 2 }, { name: 'Intel(R) UHD Graphics 770', bytes: 0 }])).toBeUndefined()
    expect(pickGpu([{ name: 'AMD Radeon RX 7800 XT', bytes: 16 * 1024 ** 3 }])).toMatchObject({ vendor: 'amd', vramGb: 16 })
  })
})

describe('Hugging Face files', () => {
  it('leaves out pieces of split models', () => {
    expect(['unet/diffusion_pytorch_model.safetensors', 'text_encoder/model.fp16.safetensors', 'model-00001-of-00002.safetensors', 'model.ckpt'].some(isSingleFile)).toBe(false)
    expect(['sd_xl_base_1.0.safetensors', 'split_files/diffusion_models/z.safetensors', 'split_files/text_encoders/t5.safetensors'].every(isSingleFile)).toBe(true)
  })
  it('guesses kinds from folders', () => {
    expect(kindFromPath('split_files/vae/ae.safetensors')).toBe('vae')
    expect(kindFromPath('x.safetensors', ['lora'])).toBe('lora')
    expect(kindFromPath('x.safetensors')).toBe('checkpoint')
  })
})

describe('Civitai', () => {
  const model = {
    id: 5, name: 'Nice', type: 'Checkpoint', nsfw: false, description: '<p>Hello</p>', creator: { username: 'me' }, stats: { downloadCount: 9 },
    modelVersions: [{
      id: 7, name: 'v2', baseModel: 'Illustrious', trainedWords: ['word,'],
      images: [{ url: 'https://image.civitai.com/a/original=true/r.jpeg', nsfwLevel: 16, type: 'image' }, { url: 'https://image.civitai.com/a/original=true/ok.jpeg', nsfwLevel: 1, type: 'image' }],
      files: [
        { id: 1, name: 'nice.safetensors', sizeKB: 1000, type: 'Model', downloadUrl: 'https://civitai.com/api/download/models/7', hashes: { SHA256: 'ABC' } },
        { id: 2, name: 'data.zip', type: 'Training Data', downloadUrl: 'https://civitai.com/api/download/models/7?type=Training' },
        { id: 3, name: 'odd.safetensors', type: 'Model', downloadUrl: 'https://elsewhere.example/x' }
      ]
    }]
  }
  const asked: { url: string; headers: Record<string, string> }[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    asked.push({ url, headers: init?.headers as Record<string, string> })
    return Response.json(/models\/5/.test(url) ? model : { items: [model, { ...model, id: 6, nsfw: true }], metadata: { nextCursor: 'abc' } })
  }

  it('searches with the right filters and hides mature results by default', async () => {
    const page = await searchCivitai(fetch, { site: 'civitai', text: 'cat', type: 'model', family: 'sdxl', sort: 'popular' }, 'key', false)
    const { searchParams } = new URL(asked.at(-1)!.url)
    expect(searchParams.getAll('baseModels')).toContain('Pony')
    expect(searchParams.get('nsfw')).toBe('false')
    expect(asked.at(-1)!.headers.Authorization).toBe('Bearer key')
    expect(page.cursor).toBe('abc')
    expect(page.hits.map((hit) => hit.id)).toEqual(['5'])
    expect(page.hits[0].previewUrl).toBe('https://image.civitai.com/a/width=450/ok.jpeg')
  })
  it('shows everything when asked to', async () => {
    const page = await searchCivitai(fetch, { site: 'civitai', text: '', type: 'model', sort: 'popular' }, '', true)
    expect(page.hits).toHaveLength(2)
    expect(page.hits[0].previewUrl).toMatch(/r\.jpeg/)
  })
  it('lists only real model files from Civitai itself', async () => {
    const details = await civitaiDetails(fetch, { id: '5' } as SearchHit, '', false)
    expect(details.description).toBe('Hello')
    expect(details.files).toHaveLength(1)
    expect(details.files[0]).toMatchObject({ filename: 'nice.safetensors', size: 1024000, sha256: 'abc', family: 'sdxl', triggerWords: ['word'], declaredKind: 'checkpoint' })
  })
})

it('decodes both live preview formats', () => {
  const jpeg = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]
  expect(decodePreview(new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, ...jpeg]).buffer)).toMatch(/^data:image\/jpeg;base64,\/9j/)
  expect(decodePreview(new Uint8Array([0, 0, 0, 4, 0, 0, 0, 2, 0x7b, 0x7d, ...jpeg]).buffer)).toMatch(/^data:image\/jpeg;base64,\/9j/)
  expect(decodePreview(new Uint8Array([0, 0, 0, 3, 0, 0, 0, 1, 9]).buffer)).toBeUndefined()
})
