// Drives the real window with a stand-in engine that never finishes starting. Needs `npm run build`.
const { _electron } = require('playwright-core')
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const root = join(__dirname, '..', '..')
const version = /COMFY_VERSION = '([^']+)'/.exec(require('node:fs').readFileSync(join(root, 'src/core/installer.ts'), 'utf8'))[1]
const dir = mkdtempSync(join(tmpdir(), 'ui-'))
const write = (path, body, options) => { const file = join(dir, path); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, body, options) }
const shapes = { 'model.diffusion_model.input_blocks.0.0.weight': [320, 4, 3, 3], 'model.diffusion_model.input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight': [320, 768], 'cond_stage_model.x': [1], 'first_stage_model.x': [1] }
const header = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(shapes).map(([k, shape]) => [k, { dtype: 'F16', shape, data_offsets: [0, 0] }]))))
const length = Buffer.alloc(8)
length.writeBigUInt64LE(BigInt(header.length))
write('settings.json', JSON.stringify({ dataDir: join(dir, 'data') }))
write('data/engine/installed.json', JSON.stringify({ comfy: version, vendor: 'cpu' }))
write(`data/engine/ComfyUI-${version}/main.py`, '')
write('data/engine/venv/bin/python', '#!/bin/sh\nexec cat\n', { mode: 0o755 })
write('data/models/checkpoints/tiny.safetensors', Buffer.concat([length, header]))
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
write('data/pictures/old.png', Buffer.from(png, 'base64'))
write('data/state/gallery/old-0.json', JSON.stringify({
  id: 'old-0', path: 'old.png', url: 'easyai://picture/old-0.png', media: 'image', createdAt: 1, modelTitle: 'tiny',
  request: { modelId: 'gone', prompt: 'a face', negative: '', width: 512, height: 512, count: 1, steps: 20, cfg: 7, sampler: 'euler', scheduler: 'normal', seed: 1, loras: [] }
}))

;(async () => {
  const app = await _electron.launch({ executablePath: require(join(root, 'node_modules/electron')), args: ['--no-sandbox', root], env: { ...process.env, EASYAI_USER_DATA: dir } })
  try {
    const page = await app.firstWindow()
    const jobs = async () => (await page.evaluate(() => window.bridge.call('getState', []))).ok.jobs
    await page.getByLabel('What do you want to see?').fill('a cat')
    for (const name of ['Portrait', 'Quick', '4']) await page.getByRole('radio', { name, exact: true }).click()
    await page.waitForTimeout(300)
    assert.equal((await jobs()).length, 0, 'choosing options must not start a picture')

    await page.getByRole('button', { name: 'Create', exact: true }).last().click()
    await page.locator('.tile.waiting').waitFor()
    const made = await jobs()
    assert.equal(made.length, 1)
    const { width, height, steps, count, prompt } = made[0].request
    assert.deepEqual({ width, height, steps, count, prompt }, { width: 448, height: 640, steps: 15, count: 4, prompt: 'a cat' })

    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.locator('.tile.waiting').waitFor({ state: 'detached' })
    assert.equal((await jobs())[0].status, 'cancelled')

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByLabel('Show mature results').check()
    await page.getByRole('button', { name: 'Create', exact: true }).first().click()
    assert.equal(await page.getByLabel('What do you want to see?').inputValue(), 'a cat', 'the prompt survives leaving the page')

    // The picture tools, from the gallery.
    await page.getByRole('button', { name: 'Gallery', exact: true }).click()
    await page.locator('.grid button').first().click()
    await page.getByRole('button', { name: 'Make bigger' }).click()
    await page.getByRole('radio', { name: '4×, to 2048 × 2048' }).click()
    assert.equal((await jobs()).filter((j) => j.tool).length, 0, 'choosing a size must not start anything')
    await page.getByRole('button', { name: 'Make bigger' }).last().click()
    await page.locator('.tile.waiting').waitFor()
    assert.deepEqual((await jobs()).find((j) => j.tool).tool, { kind: 'upscale', scale: 4 })
    await page.getByRole('button', { name: 'Fix faces' }).click()
    await page.getByRole('radio', { name: 'A little' }).click()
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
    await page.getByRole('button', { name: 'Fix faces' }).last().click()
    await page.locator('.tile.waiting').nth(1).waitFor()
    assert.deepEqual((await jobs()).filter((j) => j.tool).map((j) => j.tool.kind).sort(), ['faces', 'upscale'])
    console.log('window: ok')
  } finally {
    await app.evaluate(({ app: electron }) => electron.exit()).catch(() => {})
  }
})().catch((error) => { console.error(error); process.exit(1) })
