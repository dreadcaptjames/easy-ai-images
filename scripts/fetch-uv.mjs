// Puts the `uv` binary into vendor/uv/<platform>-<arch>/ so it ships inside the installer.
// uv is what installs Python, PyTorch and ComfyUI on the user's machine.
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const VERSION = '0.14.0'
const BASE = 'https://files.pythonhosted.org/packages/'
const WHEELS = {
  'linux-x64': [`82/2e/71128f4d8235d7d82560f0c9ab305f26880a2122e4402f464dff7aae14f1/uv-${VERSION}-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl`, 'db600d1278ae358b79cad74f956e1e147a9d234303dbf67c2749bb9f0446bb66'],
  'win32-x64': [`bf/58/06a44d31faa6c149eb8ff52b5f8788a1a7ab49a99600d648c49c96d0f53d/uv-${VERSION}-py3-none-win_amd64.whl`, 'bf2aa77b0798ddc74520593c4a89f37deca603761eec08a792587a934f42ecb3']
}

const target = process.argv[2] ?? `${process.platform}-${process.arch}`
const wheel = WHEELS[target]
if (!wheel) throw new Error(`No uv build listed for ${target}. Known: ${Object.keys(WHEELS).join(', ')}`)

const exe = target.startsWith('win32') ? 'uv.exe' : 'uv'
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'uv', target, exe)
if (existsSync(out)) {
  console.log(`uv already present: ${out}`)
  process.exit(0)
}

const response = await fetch(BASE + wheel[0])
if (!response.ok) throw new Error(`Downloading uv failed: HTTP ${response.status}`)
const zip = Buffer.from(await response.arrayBuffer())
const digest = createHash('sha256').update(zip).digest('hex')
if (digest !== wheel[1]) throw new Error(`uv checksum mismatch: got ${digest}`)

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, extract(zip, `uv-${VERSION}.data/scripts/${exe}`))
chmodSync(out, 0o755)
console.log(`uv ${VERSION} -> ${out}`)

/** Reads one file out of a zip through its central directory. */
function extract(buf, name) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  let at = buf.readUInt32LE(end + 16)
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const method = buf.readUInt16LE(at + 10)
    const size = buf.readUInt32LE(at + 20)
    const nameLength = buf.readUInt16LE(at + 28)
    const local = buf.readUInt32LE(at + 42)
    if (buf.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + size)
      return method === 0 ? data : inflateRawSync(data)
    }
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
  }
  throw new Error(`${name} not found in archive`)
}
