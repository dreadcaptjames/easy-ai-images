import updaterModule from 'electron-updater'
import type { UpdateState } from '../shared/types'

const { autoUpdater } = updaterModule
const DAY = 24 * 60 * 60_000

/**
 * Looks for new versions on the project's GitHub releases page. Nothing is downloaded, and nothing
 * is installed, until the user asks for it.
 */
export class Updater {
  state: UpdateState = { phase: 'idle' }
  private timer?: NodeJS.Timeout

  constructor(private changed: (state: UpdateState) => void, private allowed: () => boolean) {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.logger = null
    // For the test that performs a real update. Only this computer can be named, so it can't be used to slip in a fake version.
    const test = process.env.EASYAI_UPDATE_URL
    if (test && new URL(test).hostname === '127.0.0.1') autoUpdater.setFeedURL({ provider: 'generic', url: test })
    autoUpdater.on('download-progress', ({ percent }) => { if (this.state.phase === 'downloading') this.set({ ...this.state, progress: percent / 100 }) })
    // Every call below handles its own failure; without a listener these would crash the app as well.
    autoUpdater.on('error', () => {})
    if (!autoUpdater.isUpdaterActive()) this.state = { phase: 'unsupported' }
  }

  /** Checks now and once a day, for as long as the setting allows it. */
  start(): void {
    const look = () => { if (this.allowed()) void this.check(false) }
    look()
    this.timer = setInterval(look, DAY)
  }

  stop = () => clearInterval(this.timer)

  /** `asked` is true when someone pressed the button, and so deserves an answer either way. */
  async check(asked: boolean): Promise<void> {
    if (!['idle', 'current', 'error'].includes(this.state.phase)) return
    if (asked) this.set({ phase: 'checking' })
    try {
      const result = await autoUpdater.checkForUpdates()
      if (result?.isUpdateAvailable) this.set({ phase: 'available', version: result.updateInfo.version })
      else this.set({ phase: asked ? 'current' : 'idle' })
    } catch (error) {
      // A release is public for a while before its installers are finished.
      const early = (error as { code?: string }).code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND'
      this.set(!asked ? { phase: 'idle' } : { phase: 'error', error: early ? 'A new version is being prepared. Try again in half an hour.' : "Couldn't reach GitHub to check for a new version." })
    }
  }

  async download(): Promise<void> {
    const version = this.state.phase === 'available' || this.state.phase === 'error' ? this.state.version : undefined
    if (!version) return
    this.set({ phase: 'downloading', version, progress: 0 })
    try {
      // The updater compares the file with the checksum published beside it, and refuses it if they differ.
      await autoUpdater.downloadUpdate()
      this.set({ phase: 'ready', version })
    } catch (error) {
      this.set({ phase: 'error', version, error: `The update could not be downloaded. ${(error as Error).message.split('\n')[0].slice(0, 200)}` })
    }
  }

  /** Swaps in the new version and starts it. Only call this once everything else has stopped. */
  install(): Promise<void> {
    return new Promise((_resolve, reject) => {
      autoUpdater.once('error', reject)
      autoUpdater.quitAndInstall(true, true)
    })
  }

  private set(state: UpdateState): void {
    this.state = state
    this.changed(state)
  }
}
