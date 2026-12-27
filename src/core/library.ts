import { copyFile, link, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import type { DownloadItem, FamilyId, HelperInfo, LibraryModel, ModelInfo, ModelKind, RemoteFile } from '../shared/types'
import { FAMILIES, FOLDERS, HELPERS, helperIds, unsupportedReason } from './families'
import { FAST, identify } from './identify'
import { readLocalHeader } from './safetensors'
import { newId, readJson, safeFilename, shortHash, writeJson } from './util'

const MODEL_FILE = /\.(safetensors|ckpt|pt|pth|bin)$/i

/** What we remember about a file beyond what is inside it. */
interface Notes {
  title?: string; baseModel?: string; triggerWords?: string[]; pageUrl?: string; preview?: string
  kind?: ModelKind; family?: FamilyId; familyChosen?: FamilyId; addedAt?: number
}
interface CacheEntry { size: number; mtime: number; info: ModelInfo }

export class Library {
  private notes: Record<string, Notes> = {}
  private cache: Record<string, CacheEntry> = {}
  private models: LibraryModel[] = []
  private scanning?: Promise<LibraryModel[]>

  constructor(private modelsDir: string, private stateDir: string, private extraDirs: () => string[]) {}

  async load(): Promise<void> {
    this.notes = await readJson(join(this.stateDir, 'model-notes.json'), {})
    this.cache = await readJson(join(this.stateDir, 'model-cache.json'), {})
    for (const folder of Object.values(FOLDERS)) await mkdir(join(this.modelsDir, folder), { recursive: true })
    await this.scan()
  }

  list = () => this.models
  get = (id: string) => this.models.find((model) => model.id === id)

  /** Re-reads the folders. Files already looked at are remembered, so this is quick. */
  scan(): Promise<LibraryModel[]> {
    return (this.scanning ??= this.doScan().finally(() => (this.scanning = undefined)))
  }

  private async doScan(): Promise<LibraryModel[]> {
    const found: { path: string; root: string; folderKind?: ModelKind; external: boolean }[] = []
    for (const [kind, folder] of Object.entries(FOLDERS) as [ModelKind, string][]) {
      const root = join(this.modelsDir, folder)
      for (const path of await walk(root)) found.push({ path, root, folderKind: kind, external: false })
    }
    for (const root of this.extraDirs()) for (const path of await walk(root)) found.push({ path, root, external: true })

    const cache: Record<string, CacheEntry> = {}
    const models: LibraryModel[] = []
    for (const { path, root, folderKind, external } of found) {
      const file = await stat(path).catch(() => undefined)
      if (!file) continue
      const known = this.cache[path]
      const seen = known && known.size === file.size && known.mtime === file.mtimeMs ? known.info : await inspectFile(path)
      cache[path] = { size: file.size, mtime: file.mtimeMs, info: seen }
      models.push(this.describe(path, root, file.size, file.mtimeMs, seen, folderKind, external))
    }
    this.cache = cache
    this.models = this.finish(models)
    await writeJson(join(this.stateDir, 'model-cache.json'), cache)
    return this.models
  }

  private describe(path: string, root: string, size: number, mtime: number, seen: ModelInfo, folderKind: ModelKind | undefined, external: boolean): LibraryModel {
    const note = this.notes[path] ?? {}
    const info: ModelInfo = { ...seen }
    if (info.kind === 'unknown') info.kind = note.kind ?? (folderKind === 'unknown' ? undefined : folderKind) ?? 'unknown'
    // Formats we can't look inside are nearly always complete checkpoints.
    if (seen.kind === 'unknown' && info.kind === 'checkpoint') Object.assign(info, { hasTextEncoder: true, hasVae: true })
    info.family ??= note.family
    if (note.familyChosen) Object.assign(info, { family: note.familyChosen, variant: seen.family === note.familyChosen ? seen.variant : undefined })
    // Many few-step models only say so on their page, not in the file name.
    if (note.baseModel && FAST.test(note.baseModel) && info.kind !== 'lora') info.distilled = true
    const filename = basename(path)
    return {
      ...info, id: shortHash(path), path, filename, size, external, loaderName: relative(root, path),
      title: note.title ?? filename.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '), addedAt: note.addedAt ?? mtime,
      baseModel: note.baseModel, triggerWords: note.triggerWords ?? [], pageUrl: note.pageUrl, previewUrl: note.preview && `easyai://preview/${note.preview}`,
      usable: false, missingHelpers: []
    }
  }

  /** Second pass: things that depend on which other files are around. */
  private finish(models: LibraryModel[]): LibraryModel[] {
    for (const model of models) {
      if (model.kind === 'lora') model.familyLabel = model.family && FAMILIES[model.family].label
      if (model.kind !== 'checkpoint' && model.kind !== 'diffusion_model') continue
      model.problem = unsupportedReason(model)
      if (model.family) model.familyLabel = FAMILIES[model.family].label
      if (model.problem || !model.family) continue
      const family = FAMILIES[model.family]
      model.media = family.media
      model.defaults = family.defaults(model)
      model.usesNegative = family.negative && model.variant !== 'dev'
      model.needsStartImage = Boolean(model.variant?.startsWith('i2v'))
      model.canStartFromImage = family.media === 'image' || model.needsStartImage || model.family === 'wan22-5b'
      model.canEdit = model.family === 'flux2'
      model.missingHelpers = helperIds(model).filter((id) => !this.findHelper(id, models)).map(helperInfo)
      if (model.family === 'wan22-14b') {
        if (model.variant?.endsWith('low')) {
          model.problem = 'This is the second half of a Wan 2.2 pair. Pick its high-noise partner instead.'
          continue
        }
        if (!findPartner(model, models)) {
          model.problem = model.variant?.endsWith('high')
            ? 'Wan 2.2 comes as two files. Download the matching "low noise" file too.'
            : 'Wan 2.2 comes as two files, but this name doesn\'t say if it is the "high noise" or "low noise" one.'
          continue
        }
      }
      model.usable = model.missingHelpers.length === 0
    }
    return models.sort((a, b) => b.addedAt - a.addedAt)
  }

  findHelper(id: string, models = this.models): LibraryModel | undefined {
    const helper = HELPERS[id]
    return models.find((model) => model.kind === helper.kind && helper.accepts.test(model.filename))
  }

  partnerOf = (model: LibraryModel) => findPartner(model, this.models)

  /** Moves a finished download into the folder its contents call for, and remembers where it came from. */
  async adopt(item: DownloadItem, tempPath: string, preview?: string): Promise<{ path: string; info: ModelInfo }> {
    const { file } = item
    const info = file.unsafeFormat ? { kind: file.declaredKind } : await inspectFile(tempPath, file.filename)
    const kind = info.kind === 'unknown' ? file.declaredKind : info.kind
    const path = await this.freePath(join(this.modelsDir, FOLDERS[kind]), file.filename)
    await rename(tempPath, path)
    await this.annotate(path, { ...notesFrom(file), kind, preview, addedAt: Date.now() })
    await this.scan()
    return { path, info: { ...info, kind } }
  }

  /** Copies in a file the user already has. Uses no extra space when it is on the same disk. */
  async importFile(source: string): Promise<void> {
    const info = await inspectFile(source)
    const kind = info.kind === 'unknown' ? 'checkpoint' : info.kind
    const path = await this.freePath(join(this.modelsDir, FOLDERS[kind]), safeFilename(basename(source)))
    await link(source, path).catch(() => copyFile(source, path))
    await this.annotate(path, { kind, addedAt: Date.now() })
    await this.scan()
  }

  async setFamily(id: string, family: FamilyId | null): Promise<void> {
    const model = this.get(id)
    if (!model) return
    await this.annotate(model.path, { ...this.notes[model.path], familyChosen: family ?? undefined })
    await this.scan()
  }

  async remove(id: string): Promise<void> {
    const model = this.get(id)
    if (!model) return
    if (model.external) throw new Error('This file is in a folder you added, so the app will not delete it.')
    await rm(model.path)
    delete this.notes[model.path]
    await writeJson(join(this.stateDir, 'model-notes.json'), this.notes)
    await this.scan()
  }

  private async annotate(path: string, notes: Notes): Promise<void> {
    this.notes[path] = notes
    await writeJson(join(this.stateDir, 'model-notes.json'), this.notes)
  }

  private async freePath(dir: string, filename: string): Promise<string> {
    await mkdir(dir, { recursive: true })
    const taken = new Set((await readdir(dir)).map((name) => name.toLowerCase()))
    if (!taken.has(filename.toLowerCase())) return join(dir, filename)
    const extension = extname(filename)
    return join(dir, `${filename.slice(0, -extension.length || undefined)}-${newId().slice(0, 6)}${extension}`)
  }
}

export const helperInfo = (id: string): HelperInfo => ({ id, label: HELPERS[id].label, size: HELPERS[id].size })

const notesFrom = (file: RemoteFile): Notes => ({ title: file.title, baseModel: file.baseModel, triggerWords: file.triggerWords, pageUrl: file.pageUrl, family: file.family })

async function inspectFile(path: string, filename = basename(path)): Promise<ModelInfo> {
  if (!/\.safetensors$/i.test(filename)) return { kind: 'unknown' }
  return readLocalHeader(path).then((shapes) => identify(shapes, filename), () => ({ kind: 'unknown' }))
}

function findPartner(model: LibraryModel, models: LibraryModel[]): LibraryModel | undefined {
  const [mode, half] = (model.variant ?? '').split('-')
  if (half !== 'high') return undefined
  const plain = (name: string) => name.toLowerCase().replace(/high|low|(?<=[-_ .])[hl]n(?=[-_ .])/g, '*')
  const lows = models.filter((other) => other.family === 'wan22-14b' && other.variant === `${mode}-low`)
  return lows.find((other) => plain(other.filename) === plain(model.filename)) ?? (lows.length === 1 ? lows[0] : undefined)
}

async function walk(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true, recursive: true }).catch(() => [])
  return entries.filter((entry) => !entry.isDirectory() && MODEL_FILE.test(entry.name)).map((entry) => join(entry.parentPath, entry.name)).sort()
}

export function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}
