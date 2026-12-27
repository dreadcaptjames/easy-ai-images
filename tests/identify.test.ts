import { describe, expect, it } from 'vitest'
import { helperIds, loraFits, unsupportedReason } from '../src/core/families'
import { familyFromLabel, identify, noiseHalf } from '../src/core/identify'

const shapes = (entries: Record<string, number[]>) => new Map(Object.entries(entries))
const unet = (context: number, channels = 4, prefix = 'model.diffusion_model.') => ({
  [`${prefix}input_blocks.0.0.weight`]: [320, channels, 3, 3],
  [`${prefix}input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight`]: [640, context]
})
const text = { 'conditioner.embedders.0.transformer.x': [1] }
const vae = { 'first_stage_model.decoder.conv_in.weight': [512, 4, 3, 3] }

describe('identify', () => {
  it('tells the Stable Diffusion generations apart', () => {
    expect(identify(shapes({ ...unet(768), ...text, ...vae }), 'a.safetensors')).toMatchObject({ kind: 'checkpoint', family: 'sd15', hasTextEncoder: true, hasVae: true })
    expect(identify(shapes({ ...unet(2048), ...text, ...vae }), 'a.safetensors')).toMatchObject({ family: 'sdxl', distilled: false })
    expect(identify(shapes({ ...unet(1024), ...text, ...vae }), 'a.safetensors')).toMatchObject({ family: 'sd2' })
  })

  it('spots few-step models by name', () => {
    for (const name of ['juggernautXL_lightning.safetensors', 'model_4steps.safetensors', 'x-dmd2.safetensors']) {
      expect(identify(shapes({ ...unet(2048), ...text, ...vae }), name).distilled, name).toBe(true)
    }
    expect(identify(shapes({ ...unet(2048), ...text }), 'realisticVision_v51.safetensors').distilled).toBe(false)
  })

  it('refuses inpainting models instead of running them wrong', () => {
    expect(unsupportedReason(identify(shapes({ ...unet(768, 9), ...text, ...vae }), 'inpaint.safetensors'))).toMatch(/special-purpose/)
  })

  it('treats a bare diffusion model as needing helpers', () => {
    const info = identify(shapes({ 'double_blocks.0.img_attn.norm.key_norm.scale': [128], 'img_in.weight': [3072, 64], 'guidance_in.in_layer.weight': [3072, 256] }), 'flux1-dev.safetensors')
    expect(info).toMatchObject({ kind: 'diffusion_model', family: 'flux1', variant: 'dev' })
    expect(helperIds(info)).toEqual(['clip-l', 't5', 'vae-flux'])
  })

  it('separates Flux 2 sizes, which use different text readers', () => {
    const flux2 = (width: number) => shapes({ 'double_blocks.0.img_attn.norm.key_norm.scale': [128], 'double_stream_modulation_img.lin.weight': [1, 1], 'img_in.weight': [3072, 128], 'txt_in.weight': [3072, width] })
    expect(helperIds(identify(flux2(7680), 'k.safetensors'))[0]).toBe('qwen3-4b')
    expect(helperIds(identify(flux2(12288), 'k.safetensors'))[0]).toBe('qwen3-8b')
    expect(identify(flux2(7680), 'flux-2-klein-base-4b.safetensors').distilled).toBe(false)
  })

  it('tells Wan video models apart', () => {
    const wan = (inputs: number, width: number, extra = {}) => shapes({ 'head.modulation': [1, 2, width], 'patch_embedding.weight': [width, inputs, 1, 2, 2], ...extra })
    expect(identify(wan(48, 3072), 'w.safetensors').family).toBe('wan22-5b')
    expect(identify(wan(16, 1536), 'w.safetensors')).toMatchObject({ family: 'wan21', variant: 't2v-1.3b' })
    expect(identify(wan(16, 5120), 'wan2.2_t2v_high_noise.safetensors')).toMatchObject({ family: 'wan22-14b', variant: 't2v-high' })
    expect(identify(wan(36, 5120, { 'img_emb.proj.0.bias': [1280] }), 'w.safetensors')).toMatchObject({ family: 'wan21', variant: 'i2v' })
    expect(unsupportedReason(identify(wan(16, 1536, { 'vace_patch_embedding.weight': [1] }), 'w.safetensors'))).toBeTruthy()
  })

  it('recognises add-ons', () => {
    expect(identify(shapes({ 'lora_unet_down_blocks_1_attentions_0_transformer_blocks_0_attn2_to_k.lora_down.weight': [8, 2048] }), 'l.safetensors')).toEqual({ kind: 'lora', family: 'sdxl' })
    expect(identify(shapes({ 'lora_unet_down_blocks_0_attentions_0_transformer_blocks_0_attn2_to_k.lora_down.weight': [8, 768] }), 'l.safetensors')).toEqual({ kind: 'lora', family: 'sd15' })
  })

  it('reads high/low noise halves', () => {
    expect(noiseHalf('wan22_HIGH.safetensors')).toBe('high')
    expect(noiseHalf('thing-low_noise-v2.safetensors')).toBe('low')
    expect(noiseHalf('flowers_highlands.safetensors')).toBeUndefined()
  })

  it('maps Civitai labels', () => {
    expect(['Pony', 'Illustrious', 'SD 1.5', 'Flux.1 D', 'Flux.2 Klein 9B', 'ZImageTurbo', 'Wan Video 2.2 I2V-A14B', 'Wan Video 2.7', 'Qwen 2.1', 'Flux.3 Klein', 'Other'].map(familyFromLabel))
      .toEqual(['sdxl', 'sdxl', 'sd15', 'flux1', 'flux2', 'zimage', 'wan22-14b', undefined, undefined, undefined, undefined])
  })

  it('only matches add-ons to the right family', () => {
    expect(loraFits('sd15', 'sdxl')).toBe(false)
    expect(loraFits('wan21', 'wan22-14b')).toBe(true)
    expect(loraFits(undefined, 'sdxl')).toBe(true)
  })
})
