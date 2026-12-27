import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { GpuVendor, InstallProgress } from '../shared/types'
import { readJson, writeJson, type Fetch } from './util'

/** Bump these together, after running the smoke test against the new version. */
export const COMFY_VERSION = '0.50.0'
const PYTHON_VERSION = '3.13'

const PYTORCH = 'https://download.pytorch.org/whl'

/** How to get PyTorch for each kind of graphics card. From ComfyUI's docs/installation.md. */
export function torchArgs(vendor: GpuVendor, platform: NodeJS.Platform): string[] {
  const from = (index: string) => ['torch', 'torchvision', 'torchaudio', '--index-url', `${PYTORCH}/${index}`]
  switch (vendor) {
    case 'nvidia': return from('cu130')
    case 'nvidia-legacy': return from('cu126')
    case 'intel': return from('xpu')
    case 'amd':
      return platform === 'win32'
        ? ['torch[device-all]==2.13.0+rocm10.0.0', 'torchvision[device-all]==0.28.0+rocm10.0.0', 'torchaudio==2.11.0.2+rocm10.0.0', '--index-url', 'https://stable.repo.amd.com/rocm/whl-next/']
        : from('rocm7.2')
    case 'cpu': return from('cpu')
  }
}

interface Installed { comfy: string; vendor: GpuVendor }

export interface EnginePaths { root: string; python: string; comfy: string }

export interface InstallOptions {
  uv: string
  fetch: Fetch
  vendor: GpuVendor
  signal: AbortSignal
  progress(progress: InstallProgress): void
  log(line: string): void
  /** Replaces the PyTorch arguments; for networks or tests that need another source. */
  torchArgs?: string[]
  platform?: NodeJS.Platform
}

export function enginePaths(root: string, platform = process.platform): EnginePaths {
  return {
    root,
    python: platform === 'win32' ? join(root, 'venv', 'Scripts', 'python.exe') : join(root, 'venv', 'bin', 'python'),
    comfy: join(root, `ComfyUI-${COMFY_VERSION}`)
  }
}

export async function isInstalled(root: string, vendor?: GpuVendor): Promise<boolean> {
  const installed = await readJson<Installed | null>(join(root, 'installed.json'), null)
  return installed?.comfy === COMFY_VERSION && (!vendor || installed.vendor === vendor)
}

/**
 * Builds a private Python + PyTorch + ComfyUI inside `root`. Nothing outside that folder is touched,
 * no administrator rights are needed, and running it again picks up where it stopped.
 */
export async function installEngine(root: string, options: InstallOptions): Promise<void> {
  const { uv, signal, log } = options
  const paths = enginePaths(root)
  await mkdir(root, { recursive: true })
  await rm(join(root, 'installed.json'), { force: true })

  const disk = await statfs(root)
  const free = (disk.bavail * disk.bsize) / 1e9
  const needed = options.vendor === 'cpu' ? 6 : 16
  if (free < needed) throw new Error(`Setup needs about ${needed} GB of free disk space here, and there is ${free.toFixed(0)} GB.`)

  const labels = ['Getting Python', 'Getting the image engine', 'Getting the graphics card software (the big one)', 'Getting the remaining parts', 'Checking that it all works']
  const step = (index: number) => {
    log(`== ${labels[index]}`)
    const report = (detail: string) => options.progress({ step: index + 1, steps: labels.length, label: labels[index], detail })
    report('')
    return report
  }
  const env = {
    ...cleanEnv(),
    UV_CACHE_DIR: join(root, 'cache'), UV_PYTHON_INSTALL_DIR: join(root, 'python'), UV_PYTHON_PREFERENCE: 'only-managed',
    UV_NO_CONFIG: '1', UV_HTTP_TIMEOUT: '300', UV_LINK_MODE: 'hardlink', UV_SYSTEM_CERTS: 'true', VIRTUAL_ENV: join(root, 'venv')
  }
  const exec = (command: string, args: string[], report: (detail: string) => void) => runCommand(command, args, { env, cwd: root, signal, log, report })

  let report = step(0)
  await exec(uv, ['python', 'install', PYTHON_VERSION, '--no-bin'], report)
  await exec(uv, ['venv', '--python', PYTHON_VERSION, '--allow-existing', 'venv'], report)

  report = step(1)
  await fetchComfy(paths, options, exec, report)

  report = step(2)
  await exec(uv, ['pip', 'install', '--python', paths.python, ...(options.torchArgs ?? torchArgs(options.vendor, options.platform ?? process.platform))], report)

  report = step(3)
  await exec(uv, ['pip', 'install', '--python', paths.python, '-r', join(paths.comfy, 'requirements.txt')], report)

  report = step(4)
  await exec(paths.python, ['-c', 'import torch, torchvision, safetensors, aiohttp, av; print("PyTorch", torch.__version__)'], report)

  await writeJson(join(root, 'installed.json'), { comfy: COMFY_VERSION, vendor: options.vendor } satisfies Installed)
  // The download cache is several GB and of no further use. Leftover engine versions likewise.
  await rm(join(root, 'cache'), { recursive: true, force: true })
  for (const name of await readdir(root)) if (/^ComfyUI-/.test(name) && join(root, name) !== paths.comfy) await rm(join(root, name), { recursive: true, force: true })
}

async function fetchComfy(paths: EnginePaths, options: InstallOptions, exec: (command: string, args: string[], report: (detail: string) => void) => Promise<void>, report: (detail: string) => void) {
  if ((await readdir(paths.comfy).catch((): string[] => [])).includes('main.py')) return
  const archive = join(paths.root, 'comfyui.zip')
  const response = await options.fetch(`https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/v${COMFY_VERSION}.zip`, { signal: options.signal })
  if (!response.ok || !response.body) throw new Error(`Could not download ComfyUI from GitHub (HTTP ${response.status}).`)
  await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), createWriteStream(archive), { signal: options.signal })
  const unpacked = join(paths.root, 'unpacking')
  await rm(unpacked, { recursive: true, force: true })
  await exec(paths.python, ['-m', 'zipfile', '-e', archive, unpacked], report)
  await rename(join(unpacked, `ComfyUI-${COMFY_VERSION}`), paths.comfy)
  await rm(unpacked, { recursive: true, force: true })
  await rm(archive, { force: true })
}

/** The user's own Python settings must not leak into the engine. */
export function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const name of Object.keys(env)) if (/^(PYTHON(PATH|HOME|STARTUP)|VIRTUAL_ENV|CONDA_.*|PIP_.*|UV_(?!NATIVE).*|ELECTRON_.*)$/i.test(name)) delete env[name]
  return { ...env, PYTHONUTF8: '1', PYTHONNOUSERSITE: '1' }
}

function runCommand(command: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd: string; signal: AbortSignal; log(line: string): void; report(detail: string): void }): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: options.env, cwd: options.cwd, signal: options.signal, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const tail: string[] = []
    const onLine = (line: string) => {
      // eslint-disable-next-line no-control-regex
      const text = line.replace(/\x1b\[[0-9;]*m/g, '').trim()
      if (!text) return
      options.log(text)
      tail.push(text)
      if (tail.length > 12) tail.shift()
      options.report(text.slice(0, 160))
    }
    for (const stream of [child.stdout, child.stderr]) {
      let rest = ''
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        const lines = (rest + chunk).split(/[\r\n]+/)
        rest = lines.pop()!
        lines.forEach(onLine)
      }).on('end', () => onLine(rest))
    }
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(friendly(tail.join('\n')) ?? `A setup step failed:\n${tail.slice(-6).join('\n')}`))))
  })
}

function friendly(output: string): string | undefined {
  if (/no space left|os error 112|not enough space/i.test(output)) return 'Your disk filled up during setup. Free some space and try again.'
  if (/dns error|failed to fetch|error sending request|connection (refused|reset)|timed out/i.test(output)) return `Setup lost its internet connection. Try again; it will continue where it stopped.\n\n${output.split('\n').slice(-4).join('\n')}`
  return undefined
}
