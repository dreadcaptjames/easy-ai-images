import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { cleanEnv, type EnginePaths } from './installer'
import type { Graph } from './workflows'
import { newId } from './util'

/** Runs ComfyUI, and makes it quit if this app disappears, so nothing is left hogging the graphics card. */
const LAUNCHER = `import os, runpy, sys, threading
parent = int(sys.argv.pop(1))
def watch():
    if os.name == "nt":
        # Waiting on stdin here would deadlock: Windows blocks other threads that touch it while loading libraries.
        import ctypes
        kernel = ctypes.WinDLL("kernel32")
        kernel.OpenProcess.restype = ctypes.c_void_p
        handle = kernel.OpenProcess(0x00100000, False, parent)
        if not handle:
            return
        kernel.WaitForSingleObject(ctypes.c_void_p(handle), 0xFFFFFFFF)
    else:
        while sys.stdin.buffer.read(1):
            pass
    os._exit(0)
threading.Thread(target=watch, daemon=True).start()
main = sys.argv[1]
sys.argv = sys.argv[1:]
sys.path[0] = os.path.dirname(main)
runpy.run_path(main, run_name="__main__")
`

export interface EngineFolders { base: string; models: string; output: string; input: string }

export interface EngineOptions {
  paths: EnginePaths
  folders: EngineFolders
  extraModelDirs: string[]
  cpu: boolean
  embedSettings: boolean
  extraArgs?: string[]
  onExit(error: string): void
}

const EXTRA_KINDS = ['checkpoints', 'diffusion_models', 'loras', 'vae', 'text_encoders', 'clip_vision', 'embeddings', 'upscale_models', 'detection']

export class Engine {
  private child?: ChildProcess
  private log: string[] = []
  private stopping = false
  url = ''
  device = ''
  /** Why it went down by itself, if it did. */
  failure?: string

  constructor(private options: EngineOptions) {}

  async start(): Promise<void> {
    const { paths, folders } = this.options
    for (const dir of Object.values(folders)) await mkdir(dir, { recursive: true })
    const launcher = join(paths.root, 'launch.py')
    await writeFile(launcher, LAUNCHER)
    const args = [
      launcher, String(process.pid), join(paths.comfy, 'main.py'), '--listen', '127.0.0.1', '--disable-auto-launch', '--disable-partner-nodes', '--preview-method', 'auto',
      '--base-directory', folders.base, '--models-directory', folders.models, '--output-directory', folders.output, '--input-directory', folders.input
    ]
    if (this.options.extraModelDirs.length) {
      const config = join(paths.root, 'extra-models.yaml')
      const entries = this.options.extraModelDirs.map((dir, i) => [`extra${i}`, Object.fromEntries(EXTRA_KINDS.map((kind) => [kind, dir]))])
      await writeFile(config, JSON.stringify(Object.fromEntries(entries))) // JSON is valid YAML
      args.push('--extra-model-paths-config', config)
    }
    if (this.options.cpu) args.push('--cpu')
    if (!this.options.embedSettings) args.push('--disable-metadata')

    const port = await freePort()
    // Last, so the app can always find the engine whatever else was asked for.
    args.push(...(this.options.extraArgs ?? []), '--port', String(port))
    this.url = `http://127.0.0.1:${port}`
    const child = spawn(paths.python, args, { cwd: paths.comfy, env: { ...cleanEnv(), PYTHONUNBUFFERED: '1' }, stdio: [process.platform === 'win32' ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true })
    this.child = child
    child.stdin?.on('error', () => {})
    let exited: string | undefined
    for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding('utf8').on('data', (text: string) => this.remember(text))
    child.on('error', (error) => { exited ??= error.message })
    child.on('close', (code, killer) => {
      // Linux ends the biggest program when memory runs out, without giving it a chance to say anything.
      exited ??= killer === 'SIGKILL' ? OUT_OF_MEMORY : `The image engine stopped (code ${code ?? killer}).`
      if (this.stopping || !this.device) return
      this.failure = explainCrash(this.logText()) ?? exited
      this.options.onExit(this.failure)
    })

    const deadline = Date.now() + 5 * 60_000
    while (Date.now() < deadline) {
      if (this.stopping) throw new Error('Stopped')
      if (exited) throw new Error(explainCrash(this.logText()) ?? `${exited}\n${this.logText().split('\n').slice(-8).join('\n')}`)
      const stats = await fetch(`${this.url}/api/system_stats`, { signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : undefined), () => undefined) as { devices?: { name?: string }[] } | undefined
      if (stats) {
        this.device = (stats.devices?.[0]?.name ?? 'unknown').replace(/^cuda:\d+ /, '').replace(/ : (native|cudaMallocAsync)$/, '')
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    await this.stop()
    throw new Error('The image engine took too long to start.')
  }

  async stop(): Promise<void> {
    this.stopping = true
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
    child.stdin?.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), child.stdin ? 5000 : 0)
    await closed
    clearTimeout(timer)
  }

  logText = () => this.log.join('')

  private remember(text: string): void {
    // eslint-disable-next-line no-control-regex
    this.log.push(text.replace(/\x1b\[[0-9;]*m/g, ''))
    if (this.log.length > 3000) this.log.splice(0, 1000)
  }
}

const OUT_OF_MEMORY = 'Your computer ran out of memory for this one. Try a smaller size, fewer pictures at once, or a lighter model.'

function explainCrash(log: string): string | undefined {
  if (/Torch not compiled with CUDA|no kernel image is available|Found no NVIDIA driver|NVIDIA driver on your system is too old/i.test(log)) {
    return 'The graphics card driver is missing or too old. Update your graphics driver, then restart the engine.'
  }
  if (/DefaultCPUAllocator|MemoryError|paging file is too small/i.test(log.slice(-4000))) return OUT_OF_MEMORY
  return undefined
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
}

export interface RunEvents {
  progress(fraction: number, stage: string): void
  preview(dataUrl: string): void
}
export interface OutputFile { filename: string; subfolder: string; type: string }

export class GenerationError extends Error {
  constructor(message: string, readonly detail: string) { super(message) }
}

/** Steps other than sampling that take long enough to show progress for. */
const SLOW_NODES = ['SamplerCustomAdvanced', 'ImageUpscaleWithModel']

/** Sends one workflow to ComfyUI and follows it to the end. */
export async function runWorkflow(url: string, graph: Graph, events: RunEvents, signal: AbortSignal): Promise<{ files: OutputFile[]; texts: Record<string, string> }> {
  signal.throwIfAborted()
  const clientId = newId()
  const socket = new WebSocket(`${url.replace(/^http/, 'ws')}/api/ws?clientId=${clientId}`)
  socket.binaryType = 'arraybuffer'
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve()
    socket.onerror = () => reject(new Error('Lost touch with the image engine.'))
  })

  const files: OutputFile[] = []
  const texts: Record<string, string> = {}
  const samplers = Object.entries(graph).filter(([, node]) => /Sampler(Advanced|CustomAdvanced)?$/.test(node.class_type) || SLOW_NODES.includes(node.class_type)).map(([id]) => id)
  let promptId = ''
  const early: { type: string; data: Record<string, unknown> }[] = []

  const finished = new Promise<void>((resolve, reject) => {
    const handle = ({ type, data }: { type: string; data: Record<string, unknown> }) => {
      if (data.prompt_id !== promptId) return
      const node = String(data.node ?? '')
      if (type === 'executing' && data.node) events.progress(-1, stageName(graph[node]?.class_type))
      if (type === 'progress') {
        const part = samplers.indexOf(node)
        if (part >= 0) events.progress((part + Number(data.value) / Number(data.max)) / samplers.length, stageName(graph[node].class_type))
      }
      if (type === 'executed') {
        for (const value of Object.values((data.output ?? {}) as Record<string, unknown>)) {
          if (typeof (value as unknown[])?.[0] === 'string') texts[node] = (value as string[])[0]
          else if (Array.isArray(value)) files.push(...value.filter((file): file is OutputFile => Boolean(file?.filename) && file.type === 'output'))
        }
      }
      if (type === 'execution_success') resolve()
      if (type === 'execution_interrupted') reject(new DOMException('Cancelled', 'AbortError'))
      if (type === 'execution_error') reject(explainError(String(data.exception_type), String(data.exception_message), (data.traceback as string[] | undefined)?.join('') ?? ''))
    }
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') {
        const image = decodePreview(data as ArrayBuffer)
        if (image) events.preview(image)
        return
      }
      const message = JSON.parse(data)
      if (!message.data) return
      if (promptId) handle(message)
      else early.push(message)
    }
    socket.onclose = () => reject(new Error('The image engine stopped in the middle of this.'))
    queueMicrotask(() => {
      post(`${url}/api/prompt`, { prompt: graph, client_id: clientId }).then(async (response) => {
        const body = await response.json() as { prompt_id?: string; error?: { message?: string }; node_errors?: unknown }
        if (!response.ok || !body.prompt_id) throw new GenerationError('The image engine did not accept these settings.', JSON.stringify(body, null, 2))
        promptId = body.prompt_id
        early.splice(0).forEach(handle)
        if (signal.aborted) cancel()
      }).catch(reject)
    })
  })

  const cancel = () => {
    if (!promptId) return
    void post(`${url}/api/queue`, { delete: [promptId] }).catch(() => {})
    void post(`${url}/api/interrupt`, { prompt_id: promptId }).catch(() => {})
  }
  signal.addEventListener('abort', cancel)
  try {
    await finished
    return { files, texts }
  } finally {
    signal.removeEventListener('abort', cancel)
    socket.onclose = null
    socket.close()
  }
}

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** Live previews arrive as [kind, format or metadata length, ...] followed by the picture. */
export function decodePreview(buffer: ArrayBuffer): string | undefined {
  if (buffer.byteLength < 8) return undefined
  const view = new DataView(buffer)
  const kind = view.getUint32(0)
  const start = kind === 1 ? 8 : kind === 4 ? 8 + view.getUint32(4) : undefined
  if (start === undefined || start >= buffer.byteLength) return undefined
  const bytes = Buffer.from(buffer, start)
  const type = bytes[0] === 0xff ? 'jpeg' : bytes[0] === 0x89 ? 'png' : bytes.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : undefined
  return type && `data:image/${type};base64,${bytes.toString('base64')}`
}

function stageName(type = ''): string {
  if (/Loader/.test(type)) return 'Loading the model'
  if (/TextEncode/.test(type)) return 'Reading your description'
  if (/Sampler/.test(type)) return 'Painting'
  if (/Upscale/.test(type)) return 'Adding detail'
  if (/Face/.test(type)) return 'Looking for faces'
  if (/VAEDecode|Save|CreateVideo/.test(type)) return 'Finishing up'
  return 'Getting ready'
}

export function explainError(type: string, message: string, trace: string): Error {
  const detail = `${type}: ${message}\n${trace}`
  if (/OutOfMemory|out of memory|not enough memory|can't allocate/i.test(`${type} ${message}`)) {
    return new GenerationError(OUT_OF_MEMORY, detail)
  }
  if (/size mismatch|shapes cannot be multiplied|Error\(s\) in loading/i.test(message)) {
    return new GenerationError("These files don't fit together. An add-on may be made for a different kind of model.", detail)
  }
  if (/invalid load key|HeaderTooLarge|InvalidHeader|incomplete metadata|unexpected EOF/i.test(message)) {
    return new GenerationError('The model file seems damaged. Delete it and download it again.', detail)
  }
  return new GenerationError('Something went wrong while making this.', detail)
}
