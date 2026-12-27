import type { FamilyId, ModelInfo, ModelKind } from '../shared/types'
import type { TensorShapes } from './safetensors'

export const FAST = /turbo|lightning|hyper|lcm|dmd|distill|schnell|(^|[^a-z0-9])\d{1,2}[-_ ]?steps?([^a-z]|$)/i

/**
 * Works out what a model file is from the names and shapes of its tensors, using the same
 * tell-tale keys as ComfyUI's own detection (comfy/model_detection.py).
 */
export function identify(shapes: TensorShapes, filename: string): ModelInfo {
  const keys = [...shapes.keys()]
  const has = (pattern: RegExp) => keys.some((key) => pattern.test(key))

  if (has(/lora_(up|down|A|B)\b|\.lora\.(up|down)|hada_w1|lokr_w|\.dora_scale/)) return identifyLora(shapes, keys, has)
  if (keys.length <= 4 && (shapes.has('emb_params') || shapes.has('clip_l') || shapes.has('clip_g'))) {
    return { kind: 'embedding', family: shapes.has('clip_g') ? 'sdxl' : undefined }
  }
  if (has(/^(control_model\.|controlnet_|zero_convs\.|input_hint_block)/)) return { kind: 'controlnet' }

  if (has(/^detector_(short|full)\./)) return { kind: 'detector' }

  const main = identifyDiffusion(shapes, filename)
  if (main) {
    const hasTextEncoder = has(/^(cond_stage_model|conditioner\.embedders|text_encoders)\./)
    const hasVae = has(/^(first_stage_model|vae)\./)
    return { kind: hasTextEncoder || hasVae ? 'checkpoint' : 'diffusion_model', ...main, hasTextEncoder, hasVae }
  }

  if (has(/^vision_model\./) && !has(/^text_model\./)) return { kind: 'clip_vision' }
  if (has(/^(text_model\.encoder|encoder\.block\.\d+\.layer|model\.layers\.\d+\.|language_model\.|transformer\.resblocks)/)) return { kind: 'text_encoder' }
  if (has(/^(first_stage_model\.)?(decoder\.(conv_in|conv1|mid|middle)|post_quant_conv|conv2\.)/)) return { kind: 'vae' }
  if (has(/^(model\.\d+\.|conv_first\.|body\.\d+\.rdb|upsample)/) && keys.length < 3000) return { kind: 'upscaler' }
  return { kind: 'unknown' }
}

function identifyDiffusion(shapes: TensorShapes, filename: string): Pick<ModelInfo, 'family' | 'variant' | 'distilled'> | undefined {
  const prefix = ['model.diffusion_model.', 'diffusion_model.', ''].find((p) => p === '' || [...shapes.keys()].some((key) => key.startsWith(p)))!
  const shape = (key: string) => shapes.get(prefix + key)
  const has = (key: string) => shapes.has(prefix + key)
  const starts = (start: string) => [...shapes.keys()].some((key) => key.startsWith(prefix + start))
  const distilled = FAST.test(filename)

  // Classic Stable Diffusion: a UNet, told apart by the width of the text it listens to.
  if (has('input_blocks.0.0.weight')) {
    const context = [...shapes].find(([key]) => key.startsWith(prefix) && key.endsWith('attn2.to_k.weight'))?.[1][1]
    const channels = shape('input_blocks.0.0.weight')![1]
    const variant = channels === 4 ? undefined : 'special'
    if (context === 768) return { family: 'sd15', variant, distilled }
    if (context === 1024) return { family: 'sd2', variant, distilled }
    if (context === 2048) return { family: 'sdxl', variant: variant ?? (/sd_?xl_?turbo/i.test(filename) ? 'turbo-512' : undefined), distilled }
    return { variant: 'special' }
  }
  if (starts('joint_blocks.0.context_block.')) return { family: 'sd3', distilled }
  if (has('txtfusion.projector.weight')) return { family: 'krea2', distilled }

  if (starts('double_blocks.0.img_attn.norm.key_norm.')) {
    if (starts('double_stream_modulation_img.lin.')) {
      const text = shape('txt_in.weight')?.[1]
      const variant = text === 7680 ? '4b' : text === 12288 ? '9b' : text === 15360 ? 'dev' : 'special'
      return { family: 'flux2', variant, distilled: variant === 'dev' ? distilled : !/base/i.test(filename) }
    }
    if (starts('distilled_guidance_layer.')) return { family: 'chroma', variant: has('img_in.weight') ? undefined : 'special', distilled }
    if (shape('img_in.weight') && shape('img_in.weight')![1] !== 64) return { family: 'flux1', variant: 'special' }
    if (!has('img_in.weight') || starts('txt_in.individual_token_refiner')) return { variant: 'special' }
    return starts('guidance_in.') ? { family: 'flux1', variant: 'dev', distilled } : { family: 'flux1', variant: 'schnell', distilled: true }
  }

  if (has('cap_embedder.1.bias') && starts('noise_refiner.0.attention.k_norm.')) {
    const zimage = shape('cap_embedder.1.bias')![0] === 3840 && has('cap_pad_token') && has('x_embedder.weight')
    return zimage ? { family: 'zimage', distilled } : { variant: 'special' }
  }
  if (has('txt_norm.weight') && starts('transformer_blocks.0.attn.add_k_proj')) {
    const plain = shape('txt_norm.weight')![0] === 3584 && !has('time_text_embed.addition_t_embedding.weight') && !/edit|layered/i.test(filename)
    return { family: 'qwen', variant: plain ? undefined : 'special', distilled }
  }

  if (has('head.modulation') && has('patch_embedding.weight')) {
    const inputs = shape('patch_embedding.weight')![1]
    const width = shape('head.modulation')![2]
    const extras = ['vace_patch_embedding.', 'control_adapter.', 'casual_audio_encoder.', 'audio_proj.', 'face_adapter.', 'patch_embedding_', 'lq_proj_in.']
    if (extras.some(starts)) return { variant: 'special' }
    if (inputs === 48) return { family: 'wan22-5b', variant: 'ti2v', distilled }
    const half = noiseHalf(filename)
    if (inputs === 36) {
      if (starts('img_emb.')) return { family: 'wan21', variant: 'i2v', distilled }
      return { family: 'wan22-14b', variant: `i2v-${half ?? 'unknown'}`, distilled }
    }
    if (inputs === 16) {
      if (half) return { family: 'wan22-14b', variant: `t2v-${half}`, distilled }
      return { family: 'wan21', variant: width === 1536 ? 't2v-1.3b' : 't2v-14b', distilled }
    }
    return { variant: 'special' }
  }

  // Other large models ComfyUI may run but we have no simple recipe for.
  if (prefix || starts('transformer_blocks.0.') || starts('double_blocks.0.') || starts('joint_transformer_blocks.0.')) return { variant: 'special' }
  return undefined
}

/** Wan 2.2 14B ships as two files that take turns. Only the name says which is which. */
export function noiseHalf(filename: string): 'high' | 'low' | undefined {
  const name = filename.toLowerCase()
  if (/high[-_ ]?noise|(^|[-_ .])(high|hn)([-_ .]|$)/.test(name)) return 'high'
  if (/low[-_ ]?noise|(^|[-_ .])(low|ln)([-_ .]|$)/.test(name)) return 'low'
  return undefined
}

function identifyLora(shapes: TensorShapes, keys: string[], has: (pattern: RegExp) => boolean): ModelInfo {
  const kind: ModelKind = 'lora'
  const input = (pattern: RegExp) => {
    const key = keys.find((k) => pattern.test(k) && /lora_(down|A)|\.lora\.down/.test(k))
    return key && shapes.get(key)?.[1]
  }
  if (has(/text_?fusion|txtfusion/)) return { kind, family: 'krea2' }
  if (has(/context_refiner|noise_refiner/)) return { kind, family: 'zimage' }
  if (has(/joint_blocks/)) return { kind, family: 'sd3' }
  if (has(/double_blocks|single_blocks|single_transformer_blocks|double_stream/)) {
    const hidden = input(/(double_blocks[._]\d+[._]img_attn[._](qkv|proj)|single_transformer_blocks[._]\d+[._](attn[._]to_q|proj_mlp|attn[._]to_qkv_mlp_proj)|single_blocks[._]\d+[._]linear1)/)
    const flux2 = has(/double_stream_modulation|to_qkv_mlp_proj/) || hidden === 4096 || hidden === 6144 || hasFlux2Counts(keys)
    return { kind, family: flux2 ? 'flux2' : 'flux1' }
  }
  if (has(/blocks[._]\d+[._](cross_attn|self_attn|ffn)[._]/)) return { kind, family: input(/ffn[._]0/) === 3072 ? 'wan22-5b' : 'wan21' }
  if (has(/transformer_blocks[._]\d+[._](attn[._]add_[kq]_proj|img_mlp|txt_mlp)/)) return { kind, family: 'qwen' }
  if (has(/layers[._]\d+[._](attention|feed_forward)[._]/)) return { kind, family: 'zimage' }

  // UNet LoRAs: the text width gives it away, and the second text encoder only exists in SDXL.
  const context = input(/attn2[._](processor[._])?to_[kv]/)
  if (context === 2048 || has(/lora_te2_|text_encoder_2/)) return { kind, family: 'sdxl' }
  if (context === 1024) return { kind, family: 'sd2' }
  if (context === 768) return { kind, family: 'sd15' }
  if (has(/transformer_blocks[._]9|input_blocks_[78]_1_transformer/)) return { kind, family: 'sdxl' }
  return { kind }
}

/** Klein 4B shares Flux.1's width but has 5 double and 20 single blocks instead of 19 and 38. */
function hasFlux2Counts(keys: string[]): boolean {
  const highest = (pattern: RegExp) => Math.max(-1, ...keys.map((key) => Number(pattern.exec(key)?.[1] ?? -1)))
  const double = highest(/double_blocks[._](\d+)/)
  const single = highest(/single_(?:transformer_)?blocks[._](\d+)/)
  return double === 4 && single <= 19 && single !== -1
}

/** Civitai's "base model" label, for files we can't look inside (such as .ckpt). */
export function familyFromLabel(label: string | undefined): FamilyId | undefined {
  if (!label) return undefined
  const text = label.toLowerCase()
  if (/^sd 1\.|^sd1/.test(text)) return 'sd15'
  if (/^sd 2\./.test(text)) return 'sd2'
  if (/sdxl|pony(?! v7)|illustrious|noobai/.test(text)) return 'sdxl'
  if (/^sd 3/.test(text)) return 'sd3'
  if (/flux\.?\s?2/.test(text)) return 'flux2'
  if (/flux\.?\s?3/.test(text)) return undefined
  if (/flux\.?\s?1/.test(text)) return 'flux1'
  if (/chroma/.test(text)) return 'chroma'
  if (/z-?\s?image/.test(text)) return 'zimage'
  if (/krea ?2/.test(text)) return 'krea2'
  if (/^qwen$/.test(text)) return 'qwen'
  if (/^wan video 2\.2/.test(text)) return /5b/.test(text) ? 'wan22-5b' : 'wan22-14b'
  if (/^wan video (1\.3b|14b)/.test(text)) return 'wan21'
  return undefined
}
