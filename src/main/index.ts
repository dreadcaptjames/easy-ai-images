import { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, session, shell } from 'electron'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { App } from '../core/app'
import type { Api, ApiName, AppEvents, AsyncApi } from '../shared/types'
import { Updater } from './updater'

// The spell checker would download its word lists from Google, and this app promises to keep to itself.
// The updater has a session of its own, so this has to cover every session there is.
app.on('session-created', (created) => {
  created.setSpellCheckerEnabled(false)
  created.setSpellCheckerLanguages([])
})

protocol.registerSchemesAsPrivileged([{ scheme: 'easyai', privileges: { secure: true, stream: true, supportFetchAPI: true } }])

const uvName = process.platform === 'win32' ? 'uv.exe' : 'uv'
const uv = app.isPackaged ? join(process.resourcesPath, 'uv', uvName) : join(app.getAppPath(), 'vendor', 'uv', `${process.platform}-${process.arch}`, uvName)

if (process.env.EASYAI_USER_DATA) app.setPath('userData', process.env.EASYAI_USER_DATA)

let window: BrowserWindow | undefined
const emit = <K extends keyof AppEvents>(event: K, value: AppEvents[K]) => { if (window && !window.isDestroyed()) window.webContents.send('event', event, value) }
const core = new App({
  version: app.getVersion(),
  configDir: app.getPath('userData'),
  defaultDataDir: join(app.getPath('home'), 'EasyAI'),
  uv,
  // Chromium's network stack honours the system's proxy and certificate settings.
  fetch: (url, init) => net.fetch(url, init),
  secrets: {
    get available() { return safeStorage.isEncryptionAvailable() },
    lock: (text) => (safeStorage.isEncryptionAvailable() ? `enc:${safeStorage.encryptString(text).toString('base64')}` : `raw:${text}`),
    unlock: (text) => (text.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(text.slice(4), 'base64')) : text.slice(4))
  },
  emit,
  torchArgs: process.env.EASYAI_TORCH_ARGS?.split(' ')
})

const updater = new Updater((state) => emit('update', state), () => core.settings.checkForUpdates)
let installing = false

const pictures = [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
const pick = async (options: Electron.OpenDialogOptions) => (await dialog.showOpenDialog(window!, options)).filePaths[0] as string | undefined

const api: AsyncApi = {
  getState: async () => ({ ...core.state(), update: updater.state }),
  updateSettings: (patch) => core.updateSettings(patch),
  setToken: (site, token) => core.setToken(site, token),
  chooseFolder: async (title) => (await pick({ title, properties: ['openDirectory', 'createDirectory'] })) ?? null,
  chooseImage: async () => {
    const path = await pick({ title: 'Choose a picture', properties: ['openFile'], filters: pictures })
    return path ? core.importImage(basename(path), await readFile(path)) : null
  },
  importImage: (name, data) => core.importImage(name, data),
  useAsStartImage: (id) => core.useAsStartImage(id),

  installEngine: async () => { void core.installEngine() },
  cancelInstall: async () => core.cancelInstall(),
  restartEngine: async () => { void core.startEngine() },
  engineLog: async () => core.engineLog(),
  openAdvanced: async () => { if (core.engineState.phase === 'ready') await shell.openExternal(core.engineState.url) },

  search: (query) => core.search(query),
  details: (hit) => core.details(hit),
  inspect: (file) => core.inspect(file),
  download: async (file) => core.download(file),
  pauseDownload: async (id) => core.downloads.pause(id),
  resumeDownload: async (id) => core.downloads.resume(id),
  removeDownload: (id) => core.downloads.remove(id),
  starters: async () => core.starters(),
  installStarter: async (id) => core.installStarter(id),

  models: () => core.models(),
  installHelpers: async (id) => core.installHelpers(id),
  setFamily: (id, family) => core.library.setFamily(id, family),
  deleteModel: (id) => core.library.remove(id),
  importModel: async () => {
    const path = await pick({ title: 'Choose a model file', properties: ['openFile'], filters: [{ name: 'Models', extensions: ['safetensors', 'ckpt', 'pt', 'pth'] }] })
    if (path) await core.library.importFile(path)
  },

  generate: async (request) => core.generate(request),
  improve: async (id, tool) => core.improve(id, tool),
  cancelJob: async (id) => core.cancelJob(id),
  gallery: async () => core.gallery(),
  deleteGalleryItem: (id) => core.deleteGalleryItem(id),

  checkForUpdate: () => updater.check(true),
  downloadUpdate: async () => { void updater.download() },
  installUpdate: async () => {
    if (updater.state.phase !== 'ready') return
    if (core.busy) throw new Error('Something is still being made. Wait for it to finish, or stop it, then update.')
    installing = true
    app.quit()
  },

  openExternal: (url) => openExternal(url),
  showInFolder: async (what) => {
    if (what === 'data') await shell.openPath(core.dirs.root)
    else {
      const path = 'gallery' in what ? core.galleryItem(what.gallery)?.path : core.library.get(what.model)?.path
      if (path) shell.showItemInFolder(path)
    }
  }
}

const RELEASES = 'https://github.com/dreadcaptjames/easy-ai-images/releases/latest'

async function openExternal(url: string): Promise<void> {
  if (new URL(url).protocol === 'https:') await shell.openExternal(url)
}

/** Hands the window its pictures and videos, answering range requests so video can be scrubbed. */
async function serveFile(request: Request): Promise<Response> {
  const path = core.resolveUrl(request.url)
  const size = path ? await stat(path).then((s) => s.size, () => undefined) : undefined
  if (!path || size === undefined) return new Response(null, { status: 404 })
  const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.mp4': 'video/mp4' }[extname(path).toLowerCase()] ?? 'application/octet-stream'
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') ?? '')
  const start = range ? Number(range[1]) : 0
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  const headers: Record<string, string> = { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes' }
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  return new Response(Readable.toWeb(createReadStream(path, { start, end })) as unknown as ReadableStream, { status: range ? 206 : 200, headers })
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1280, height: 840, minWidth: 900, minHeight: 620, title: 'Easy AI Images', autoHideMenuBar: true, backgroundColor: '#1c1d1f',
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      spellcheck: false
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus() })
  app.on('window-all-closed', () => app.quit())

  let stopped = false
  app.on('before-quit', (event) => {
    if (stopped) return
    event.preventDefault()
    updater.stop()
    void core.stop().catch(() => {}).finally(async () => {
      stopped = true
      if (installing) {
        // The new version starts before this one is quite gone, and must not think it is a second copy.
        app.releaseSingleInstanceLock()
        await updater.install().catch((error: Error) => dialog.showErrorBox('The update could not be installed', `${error.message}\n\nThis version still works. You can also get the new one from ${RELEASES}`))
      }
      app.quit()
    })
  })

  void app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === 'clipboard-sanitized-write' || permission === 'fullscreen'))
    protocol.handle('easyai', serveFile)
    try {
      await core.start()
    } catch (error) {
      dialog.showErrorBox('Easy AI Images could not open its folder', `${core.settings?.dataDir ?? ''}\n\n${error instanceof Error ? error.message : error}\n\nIf it is on an external drive, connect the drive and try again.`)
      stopped = true
      app.quit()
      return
    }
    ipcMain.handle('api', async (event, name: ApiName, args: unknown[]) => {
      if (event.senderFrame !== window?.webContents.mainFrame || !Object.hasOwn(api, name)) throw new Error('Not allowed')
      // Electron rewrites thrown errors into something unreadable, so carry the message across by hand.
      try {
        return { ok: await (api[name] as (...args: unknown[]) => Promise<ReturnType<Api[ApiName]>>)(...args) }
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) }
      }
    })
    createWindow()
    updater.start()
  })
}
