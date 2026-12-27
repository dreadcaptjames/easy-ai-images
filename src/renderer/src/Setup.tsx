import { useState } from 'react'
import type { GpuVendor } from '../../shared/types'
import { api } from './api'
import { Bar, useShell } from './ui'

export const GPU_LABELS: Record<GpuVendor, string> = {
  nvidia: 'NVIDIA (RTX, or GTX 16 series)', 'nvidia-legacy': 'NVIDIA (GTX 10 series or older)', amd: 'AMD Radeon', intel: 'Intel Arc', cpu: 'No graphics card'
}

export function Setup() {
  const { state, attempt } = useShell()
  const { hardware, settings, engine } = state
  const [log, setLog] = useState<string>()
  const vendor = settings.gpu === 'auto' ? hardware.vendor : settings.gpu

  if (engine.phase === 'installing') {
    const { step, steps, label, detail } = engine.progress
    return (
      <div className="setup"><div className="setup-card">
        <h1>Setting things up</h1>
        <p>This happens once. It downloads several gigabytes, so it can take a while. You can leave the window and come back.</p>
        <ol className="steps" aria-label="Progress">{Array.from({ length: steps }, (_, i) => <li key={i} data-state={i + 1 < step ? 'done' : i + 1 === step ? 'now' : 'later'} />)}</ol>
        <p className="setup-step"><strong>Step {step} of {steps}: {label}</strong></p>
        <Bar label={label} />
        <p className="mono" aria-hidden="true">{detail || ' '}</p>
        <button onClick={() => void attempt(api.cancelInstall)}>Stop for now</button>
      </div></div>
    )
  }

  const chooseFolder = () => attempt(async () => {
    const dir = await api.chooseFolder('Where should models and pictures be kept?')
    if (dir) await api.updateSettings({ dataDir: dir })
  })
  return (
    <div className="setup"><div className="setup-card">
      <h1>Make pictures and video on your own computer</h1>
      <p>Easy AI Images sets up everything it needs in one folder. No account, nothing sent to the cloud, and no one else decides what you can make.</p>
      {engine.phase === 'install-failed' && (
        <div className="problem" role="alert">
          <strong>Setup didn't finish</strong><p className="pre">{engine.error}</p>
          <button className="quiet" onClick={() => void attempt(async () => setLog(await api.engineLog()))}>Show details</button>
          {log && <pre className="log">{log}</pre>}
        </div>
      )}
      <dl className="facts">
        <dt>Graphics card</dt>
        <dd>
          <strong>{hardware.gpuName ?? 'None found'}</strong>{hardware.vramGb ? `, ${hardware.vramGb} GB` : ''}
          <label className="inline">Set up for <select value={settings.gpu} onChange={(e) => void attempt(() => api.updateSettings({ gpu: e.target.value as GpuVendor | 'auto' }))}>
            <option value="auto">what was found ({GPU_LABELS[hardware.vendor]})</option>
            {(Object.keys(GPU_LABELS) as GpuVendor[]).map((v) => <option key={v} value={v}>{GPU_LABELS[v]}</option>)}
          </select></label>
          {vendor === 'cpu' && <small>It will work, but one picture can take several minutes and video isn't practical.</small>}
          {vendor === 'amd' && state.platform === 'win32' && <small>Needs Windows 11, a current AMD driver and a Radeon RX 6000 or newer.</small>}
        </dd>
        <dt>Folder</dt>
        <dd><strong className="path">{settings.dataDir}</strong> <button className="link" onClick={() => void chooseFolder()}>Change</button>
          <small>Setup needs about {vendor === 'cpu' ? 6 : 16} GB. Models add 2 to 20 GB each, so pick a roomy drive.</small></dd>
      </dl>
      <button className="primary big" onClick={() => void attempt(api.installEngine)}>{engine.phase === 'install-failed' ? 'Try again' : 'Set up'}</button>
    </div></div>
  )
}
