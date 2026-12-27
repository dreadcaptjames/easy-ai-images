import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { promisify } from 'node:util'
import type { Hardware } from '../shared/types'

const run = promisify(execFile)
const GB = 1024 ** 3

/** Cards from before the RTX/GTX 16 series need an older build of PyTorch. */
export const isLegacyNvidia = (name: string) => /\b(gtx|gt)\s*(7|8|9|10)\d\d\b|titan (x|v|xp)\b|quadro [pmk]\d|tesla [pmkv]\d/i.test(name)

export function parseNvidiaSmi(output: string): { gpuName: string; vramGb: number } | undefined {
  const cards = output.split('\n').map((line) => /^(.+),\s*(\d+)\s*$/.exec(line.trim())).filter((match) => match !== null)
    .map((match) => ({ gpuName: match[1].trim(), vramGb: Math.round(Number(match[2]) / 1024) }))
  return cards.sort((a, b) => b.vramGb - a.vramGb)[0]
}

export function vendorOf(name: string): 'nvidia' | 'amd' | 'intel' | undefined {
  if (/nvidia|geforce|quadro/i.test(name)) return 'nvidia'
  if (/\b(amd|radeon)\b/i.test(name)) return 'amd'
  if (/intel.*\barc\b/i.test(name)) return 'intel'
  return undefined
}

export async function detectHardware(): Promise<Hardware> {
  const ramGb = Math.round(totalmem() / GB)
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { timeout: 10_000, windowsHide: true }).then((r) => parseNvidiaSmi(r.stdout), () => undefined)
  if (smi) return { vendor: isLegacyNvidia(smi.gpuName) ? 'nvidia-legacy' : 'nvidia', ...smi, ramGb }
  const other = await (process.platform === 'win32' ? windowsGpu() : linuxGpu()).catch(() => undefined)
  return other ? { ...other, ramGb } : { vendor: 'cpu', ramGb }
}

async function windowsGpu(): Promise<Omit<Hardware, 'ramGb'> | undefined> {
  // The usual WMI number tops out at 4 GB, so read the driver's own value from the registry.
  const script = "Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.DriverDesc)|$($_.'HardwareInformation.qwMemorySize')\" }"
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20_000, windowsHide: true })
  return pickGpu(stdout.split(/\r?\n/).map((line) => line.split('|')).filter(([name]) => name).map(([name, bytes]) => ({ name, bytes: Number(bytes) || 0 })))
}

async function linuxGpu(): Promise<Omit<Hardware, 'ramGb'> | undefined> {
  const cards: { name: string; bytes: number }[] = []
  for (const card of (await readdir('/sys/class/drm')).filter((name) => /^card\d+$/.test(name))) {
    const read = (file: string) => readFile(`/sys/class/drm/${card}/device/${file}`, 'utf8').then((text) => text.trim(), () => '')
    const vendor = await read('vendor')
    const bytes = Number(await read('mem_info_vram_total')) || 0
    if (vendor === '0x1002') cards.push({ name: 'AMD Radeon', bytes })
    if (vendor === '0x10de') cards.push({ name: 'NVIDIA graphics card', bytes })
    // On Linux only the separate Arc cards use the xe/i915 driver with their own memory; built-in ones are too slow to help.
    if (vendor === '0x8086' && (await read('class')).startsWith('0x0380')) cards.push({ name: 'Intel Arc', bytes })
  }
  return pickGpu(cards)
}

export function pickGpu(cards: { name: string; bytes: number }[]): Omit<Hardware, 'ramGb'> | undefined {
  const usable = cards.flatMap(({ name, bytes }) => {
    const vendor = vendorOf(name)
    // Chips built into the processor report little or no memory of their own.
    if (!vendor || (vendor === 'amd' && bytes < 3.5 * GB)) return []
    const kind = vendor === 'nvidia' && isLegacyNvidia(name) ? 'nvidia-legacy' as const : vendor
    return [{ vendor: kind, gpuName: name, vramGb: bytes ? Math.round(bytes / GB) : undefined }]
  })
  return usable.sort((a, b) => (b.vramGb ?? 0) - (a.vramGb ?? 0))[0]
}
