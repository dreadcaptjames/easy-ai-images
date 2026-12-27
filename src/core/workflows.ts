import type { GenRequest, ModelInfo } from '../shared/types'
import { FAMILIES } from './families'

export type Link = [node: string, output: number]
export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>

export interface Resolved {
  info: ModelInfo
  /** File names as ComfyUI lists them. */
  model: string
  /** Wan 2.2 14B only: the low-noise half that finishes what `model` starts. */
  partner?: string
  helpers: Record<string, string>
  loras: { name: string; strength: number }[]
  startImage?: string
  outputPrefix: string
}

// The makers of Wan trained it against this exact text, and recommend it whenever nothing else is given.
const WAN_NEGATIVE = '色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走'

class Builder {
  graph: Graph = {}
  private next = 1
  add(class_type: string, inputs: Record<string, unknown>): string {
    const id = String(this.next++)
    this.graph[id] = { class_type, inputs }
    return id
  }
}

export function buildWorkflow(req: GenRequest, files: Resolved): Graph {
  const { info } = files
  if (!info.family) throw new Error('Unknown model type')
  const family = FAMILIES[info.family]
  const b = new Builder()
  const one = (type: string, inputs: Record<string, unknown>, output = 0): Link => [b.add(type, inputs), output]
  const need = (id: string) => {
    const name = files.helpers[id]
    if (!name) throw new Error(`Missing helper file: ${id}`)
    return name
  }

  // --- load the model and its helpers
  let model: Link
  let clip: Link | undefined
  let vae: Link | undefined
  if (info.kind === 'checkpoint') {
    const loader = b.add('CheckpointLoaderSimple', { ckpt_name: files.model })
    model = [loader, 0]
    if (info.hasTextEncoder) clip = [loader, 1]
    if (info.hasVae) vae = [loader, 2]
  } else {
    model = one('UNETLoader', { unet_name: files.model, weight_dtype: 'default' })
  }
  clip ??= loadText()
  vae ??= one('VAELoader', { vae_name: need(family.vae) })
  let partner = files.partner ? one('UNETLoader', { unet_name: files.partner, weight_dtype: 'default' }) : undefined

  function loadText(): Link {
    const single = (id: string, type: string) => one('CLIPLoader', { clip_name: need(id), type, device: 'default' })
    switch (info.family) {
      case 'sd15': return single('clip-l', 'stable_diffusion')
      case 'sdxl': return one('DualCLIPLoader', { clip_name1: need('clip-l'), clip_name2: need('clip-g'), type: 'sdxl', device: 'default' })
      case 'sd3': return one('TripleCLIPLoader', { clip_name1: need('clip-l'), clip_name2: need('clip-g'), clip_name3: need('t5') })
      case 'flux1': return one('DualCLIPLoader', { clip_name1: need('clip-l'), clip_name2: need('t5'), type: 'flux', device: 'default' })
      case 'flux2': return single(info.variant === '9b' ? 'qwen3-8b' : info.variant === 'dev' ? 'mistral3' : 'qwen3-4b', 'flux2')
      case 'chroma': return one('T5TokenizerOptions', { clip: single('t5', 'chroma'), min_padding: 0, min_length: 0 })
      case 'zimage': return single('qwen3-4b', 'lumina2')
      case 'krea2': return single('qwen3vl-4b', 'krea2')
      case 'qwen': return single('qwen25vl-7b', 'qwen_image')
      case 'wan21': case 'wan22-5b': case 'wan22-14b': return single('umt5', 'wan')
      default: throw new Error('This model file is missing its text reader.')
    }
  }

  // --- add-ons
  for (const lora of files.loras) {
    if (family.media === 'video') {
      // Wan 2.2 add-ons come in matching halves; one without a half in its name goes to both.
      const half = /high[-_ ]?noise/i.test(lora.name) ? 'high' : /low[-_ ]?noise/i.test(lora.name) ? 'low' : 'both'
      const apply = (to: Link) => one('LoraLoaderModelOnly', { model: to, lora_name: lora.name, strength_model: lora.strength })
      if (half !== 'low' || !partner) model = apply(model)
      if (half !== 'high' && partner) partner = apply(partner)
    } else {
      const node = b.add('LoraLoader', { model, clip, lora_name: lora.name, strength_model: lora.strength, strength_clip: lora.strength })
      model = [node, 0]
      clip = [node, 1]
    }
  }

  const shift = { zimage: 3, qwen: 3.1, chroma: 1 }[info.family as string]
  if (shift) model = one('ModelSamplingAuraFlow', { model, shift })
  if (family.media === 'video') {
    const amount = info.family === 'wan22-14b' ? 5 : 8
    model = one('ModelSamplingSD3', { model, shift: amount })
    if (partner) partner = one('ModelSamplingSD3', { model: partner, shift: amount })
  }

  // --- the words
  // At guidance 1 the negative side is never looked at, so skip the work of reading it.
  const guidanceInPrompt = info.family === 'flux1' || (info.family === 'flux2' && info.variant === 'dev')
  const usesNegative = family.negative && !guidanceInPrompt && req.cfg > 1
  let positive = one('CLIPTextEncode', { text: req.prompt, clip })
  const negativeText = req.negative.trim() || (family.media === 'video' ? WAN_NEGATIVE : '')
  let negative = usesNegative ? one('CLIPTextEncode', { text: negativeText, clip }) : one('ConditioningZeroOut', { conditioning: positive })
  if (guidanceInPrompt && info.variant !== 'schnell') positive = one('FluxGuidance', { conditioning: positive, guidance: req.cfg })
  const cfg = guidanceInPrompt ? 1 : req.cfg

  const { width, height } = req
  const picture = files.startImage
    ? one('ImageScale', { image: one('LoadImage', { image: files.startImage }), upscale_method: 'lanczos', width, height, crop: 'center' })
    : undefined

  // --- video
  if (family.media === 'video') {
    const fps = family.defaults(info).fps!
    const length = Math.max(1, Math.round((req.seconds ?? 2) * fps / 4)) * 4 + 1
    let latent: Link
    if (info.family === 'wan22-5b') {
      latent = one('Wan22ImageToVideoLatent', { vae, width, height, length, batch_size: 1, ...(picture && { start_image: picture }) })
    } else if (info.variant?.startsWith('i2v')) {
      if (!picture) throw new Error('This model turns a picture into a video, so it needs a start picture.')
      const seen = info.family === 'wan21'
        ? { clip_vision_output: one('CLIPVisionEncode', { clip_vision: one('CLIPVisionLoader', { clip_name: need('clip-vision-h') }), image: picture, crop: 'none' }) }
        : {}
      const node = b.add('WanImageToVideo', { positive, negative, vae, width, height, length, batch_size: 1, start_image: picture, ...seen })
      positive = [node, 0]
      negative = [node, 1]
      latent = [node, 2]
    } else {
      latent = one('EmptyHunyuanLatentVideo', { width, height, length, batch_size: 1 })
    }

    const common = { steps: req.steps, cfg, sampler_name: req.sampler, scheduler: req.scheduler, positive, negative }
    let done: Link
    if (info.family === 'wan22-14b') {
      if (!partner) throw new Error('Wan 2.2 needs both its high-noise and low-noise files.')
      const half = Math.max(1, Math.floor(req.steps / 2))
      const begun = one('KSamplerAdvanced', { ...common, model, add_noise: 'enable', noise_seed: req.seed, latent_image: latent, start_at_step: 0, end_at_step: half, return_with_leftover_noise: 'enable' })
      done = one('KSamplerAdvanced', { ...common, model: partner, add_noise: 'disable', noise_seed: 0, latent_image: begun, start_at_step: half, end_at_step: 10000, return_with_leftover_noise: 'disable' })
    } else {
      done = one('KSampler', { ...common, model, seed: req.seed, latent_image: latent, denoise: 1 })
    }
    const frames = one('VAEDecode', { samples: done, vae })
    b.add('SaveVideo', { video: one('CreateVideo', { images: frames, fps }), filename_prefix: files.outputPrefix, format: 'mp4', 'format.codec': 'h264' })
    return b.graph
  }

  // --- pictures
  const editing = Boolean(picture) && req.imageMode === 'edit' && info.family === 'flux2'
  let denoise = 1
  let latent: Link
  if (picture && !editing) {
    denoise = Math.min(1, Math.max(0.05, req.strength ?? 0.6))
    latent = one('VAEEncode', { pixels: picture, vae })
    if (req.count > 1) latent = one('RepeatLatentBatch', { samples: latent, amount: req.count })
  } else {
    const empty = info.family === 'flux2' ? 'EmptyFlux2LatentImage' : ['sd15', 'sd2', 'sdxl'].includes(info.family) ? 'EmptyLatentImage' : 'EmptySD3LatentImage'
    latent = one(empty, { width, height, batch_size: req.count })
  }
  if (editing) {
    const reference = one('VAEEncode', { pixels: picture, vae })
    positive = one('ReferenceLatent', { conditioning: positive, latent: reference })
    negative = one('ReferenceLatent', { conditioning: negative, latent: reference })
  }

  let done: Link
  if (info.family === 'flux2') {
    let sigmas = one('Flux2Scheduler', { steps: denoise < 1 ? Math.ceil(req.steps / denoise) : req.steps, width, height })
    if (denoise < 1) sigmas = one('SplitSigmasDenoise', { sigmas, denoise }, 1)
    done = one('SamplerCustomAdvanced', {
      noise: one('RandomNoise', { noise_seed: req.seed }),
      guider: one('CFGGuider', { model, positive, negative, cfg }),
      sampler: one('KSamplerSelect', { sampler_name: req.sampler }),
      sigmas,
      latent_image: latent
    })
  } else {
    done = one('KSampler', { model, seed: req.seed, steps: req.steps, cfg, sampler_name: req.sampler, scheduler: req.scheduler, positive, negative, latent_image: latent, denoise })
  }
  b.add('SaveImage', { images: one('VAEDecode', { samples: done, vae }), filename_prefix: files.outputPrefix })
  return b.graph
}
