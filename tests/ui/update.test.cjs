// Installs the build in dist/, offers it a newer version from a local server, and lets it update itself.
// Run after `npm run dist:linux` or `npm run dist:win`. On Windows this also proves the installer works.
const { _electron } = require('playwright-core')
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } = require('node:fs')
const http = require('node:http')
const { tmpdir } = require('node:os')
const { basename, join } = require('node:path')

const root = join(__dirname, '..', '..')
const windows = process.platform === 'win32'
const { version } = require(join(root, 'package.json'))
const NEXT = version.replace(/\d+$/, (patch) => Number(patch) + 1)
const dir = mkdtempSync(join(tmpdir(), 'update-'))
const log = (...text) => console.log(new Date().toISOString().slice(11, 19), ...text)
const only = (folder, pattern) => { const found = readdirSync(folder).filter((name) => pattern.test(name)); assert.equal(found.length, 1, `${folder}: ${found}`); return join(folder, found[0]) }
const until = async (what, check, seconds = 120) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 300)) }
  throw new Error(`Gave up waiting for: ${what}`)
}
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

function install() {
  if (windows) {
    execFileSync(only(join(root, 'dist'), /win-x64\.exe$/), ['/S'], { timeout: 180_000 })
    // Where Windows itself says the app is, from its list of installed programs.
    const find = "Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*, HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'Easy AI Images*' } | ForEach-Object { $_.DisplayIcon }"
    const icon = execFileSync('powershell.exe', ['-NoProfile', '-Command', find], { encoding: 'utf8' }).trim()
    const exe = icon.split(/\r?\n/)[0].replace(/,\d+$/, '')
    log('Windows lists it at', JSON.stringify(icon))
    assert.ok(existsSync(exe), `the installer should have made ${exe}`)
    return { exe, file: exe }
  }
  // A name of the user's own choosing, which has to survive the update.
  const file = join(dir, 'my-app.AppImage')
  copyFileSync(only(join(root, 'dist'), /\.AppImage$/), file)
  chmodSync(file, 0o755)
  execFileSync(file, ['--appimage-extract'], { cwd: dir, stdio: 'ignore' })
  return { exe: join(dir, 'squashfs-root', 'easy-ai-images'), file }
}

;(async () => {
  const next = join(dir, 'next')
  log(`building ${NEXT} to update to`)
  const builder = join(root, 'node_modules', 'electron-builder', 'cli.js')
  const built = spawnSync(process.execPath, [builder, windows ? '--win' : '--linux', ...(windows ? [] : ['AppImage']), '--x64', '--publish', 'never', `-c.extraMetadata.version=${NEXT}`, `-c.directories.output=${next}`], { cwd: root, encoding: 'utf8' })
  assert.equal(built.status, 0, built.stdout + built.stderr)

  const asked = []
  const server = http.createServer((req, res) => {
    const file = join(next, basename(decodeURIComponent(req.url.split('?')[0])))
    asked.push(basename(file))
    if (!existsSync(file)) return res.writeHead(404).end()
    res.writeHead(200, { 'content-length': statSync(file).size })
    createReadStream(file).pipe(res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

  const { exe, file } = install()
  log('installed', file)
  mkdirSync(join(dir, 'user'), { recursive: true })
  writeFileSync(join(dir, 'user', 'settings.json'), JSON.stringify({ dataDir: join(dir, 'data') }))
  // Something of the user's that must still be there afterwards.
  for (const [path, body] of Object.entries({ 'engine/installed.json': '{"comfy":"none","vendor":"cpu"}', 'pictures/keep.png': 'mine' })) {
    mkdirSync(join(dir, 'data', path, '..'), { recursive: true })
    writeFileSync(join(dir, 'data', path), body)
  }
  const env = {
    ...process.env, EASYAI_USER_DATA: join(dir, 'user'), EASYAI_UPDATE_URL: `http://127.0.0.1:${server.address().port}`,
    ...(windows ? {} : { APPIMAGE: file, APPIMAGE_EXTRACT_AND_RUN: '1', ELECTRON_DISABLE_SANDBOX: '1' })
  }
  const launch = async (path) => {
    const app = await _electron.launch({ executablePath: path, args: windows ? [] : ['--no-sandbox'], env })
    return { app, page: await app.firstWindow() }
  }
  const stateOf = async (page) => (await page.evaluate(() => window.bridge.call('getState', []))).ok

  const old = await launch(exe)
  assert.equal((await stateOf(old.page)).version, version)
  const phase = async () => (await stateOf(old.page)).update
  assert.deepEqual(await until('the new version to be noticed', async () => { const u = await phase(); return u.phase !== 'idle' && u }, 30), { phase: 'available', version: NEXT })
  assert.ok(asked.every((name) => name.endsWith('.yml')), 'nothing may be downloaded before the user agrees')
  log('noticed', NEXT)
  await old.page.evaluate(() => window.bridge.call('downloadUpdate', []))
  const ready = await until('the download', async () => { const u = await phase(); return u.phase !== 'downloading' && u })
  assert.equal(ready.phase, 'ready', JSON.stringify(ready))
  log('downloaded')

  const before = asked.length
  // Not the app's own "close", which waits for output pipes that the new version inherits.
  const closed = new Promise((resolve) => old.app.process().once('exit', resolve))
  void old.page.evaluate(() => window.bridge.call('installUpdate', [])).catch(() => {})
  await closed
  if (windows) {
    // Windows reopens the app through the desktop, without this test's settings, so look at the program itself.
    const look = `(Get-Item '${exe}' -ErrorAction SilentlyContinue).VersionInfo.ProductVersion; @(Get-Process 'Easy AI Images' -ErrorAction SilentlyContinue).Count`
    let seen
    await until('the new version to start by itself', () => {
      const now = execFileSync('powershell.exe', ['-NoProfile', '-Command', look], { encoding: 'utf8' }).trim().split(/\r?\n/).join(' running: ')
      if (now !== seen) log('installed:', (seen = now))
      return now.startsWith(NEXT) && !now.endsWith(' 0')
    })
  } else {
    // The new version looks for updates when it starts, which shows it was opened again by itself.
    await until('the new version to start by itself', () => asked.length > before)
  }
  log('started again by itself')
  await new Promise((resolve) => setTimeout(resolve, 3000))
  if (windows) spawnSync('taskkill', ['/F', '/T', '/IM', 'Easy AI Images.exe'])
  else for (const name of ['my-app.AppImage', 'appimage_extracted']) spawnSync('pkill', ['-f', name])
  await new Promise((resolve) => setTimeout(resolve, 2000))

  if (!windows) {
    assert.equal(sha(file), sha(only(next, /\.AppImage$/)), 'the file is replaced under the same name')
    execFileSync(file, ['--appimage-extract'], { cwd: dir, stdio: 'ignore' })
  }
  const fresh = await launch(exe)
  const state = await stateOf(fresh.page)
  assert.equal(state.version, NEXT)
  assert.equal(state.settings.dataDir, join(dir, 'data'), 'settings survive')
  assert.equal(readFileSync(join(dir, 'data', 'pictures', 'keep.png'), 'utf8'), 'mine')
  await fresh.app.close()
  server.close()
  log(`update: ok, ${version} became ${NEXT}`)
  process.exit(0)
})().catch((error) => { console.error(error); process.exit(1) })
