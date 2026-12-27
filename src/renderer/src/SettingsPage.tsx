import { useState } from 'react'
import type { GpuVendor, Settings } from '../../shared/types'
import { api } from './api'
import { UpdateNotice } from './AppShell'
import { TokenField } from './Models'
import { GPU_LABELS } from './Setup'
import { Dialog, useShell } from './ui'

export function SettingsPage() {
  const { state, attempt } = useShell()
  const { hardware, engine } = state
  // Show a change at once instead of waiting for it to be saved.
  const [pending, setPending] = useState<Partial<Settings>>({})
  const settings = { ...state.settings, ...pending }
  const [log, setLog] = useState<string>()
  const [options, setOptions] = useState(settings.engineOptions)
  const save = (patch: Partial<Settings>) => {
    setPending(patch)
    void attempt(() => api.updateSettings(patch).finally(() => setPending({})))
  }
  return (
    <div className="page settings">
      <h1>Settings</h1>
      <section><h2>Search</h2>
        <label className="check"><input type="checkbox" checked={settings.showMature} onChange={(e) => save({ showMature: e.target.checked })} /><span>Show mature results<small>Includes adult content when you search. What you make is never filtered either way.</small></span></label>
      </section>
      <section><h2>Site keys</h2>
        <p className="hint">Some downloads are only for signed-in people. A free key from the site fixes that. Keys stay on this computer{settings.encryptedTokens ? ', encrypted' : ' (this system has no key store, so they are saved as plain text)'}, and are only sent to the site they belong to.</p>
        <TokenField site="civitai" /><TokenField site="huggingface" />
      </section>
      <section><h2>Folders</h2>
        <p><strong className="path">{settings.dataDir}</strong></p>
        <div className="actions"><button onClick={() => void attempt(() => api.showInFolder('data'))}>Open</button>
          <button onClick={() => void attempt(async () => { const dir = await api.chooseFolder('Choose a different folder'); if (dir) await api.updateSettings({ dataDir: dir }) })}>Use another folder</button></div>
        <p className="hint">Switching folders doesn't move anything. To move everything, copy the folder yourself first, then choose the copy and let setup run again there.</p>
        <h3>Models you already have</h3>
        <p className="hint">Point to a folder from ComfyUI, Automatic1111 or anywhere else, and its models show up here without copying.</p>
        <ul className="files">{settings.extraModelDirs.map((dir) => <li key={dir}><span className="path grow">{dir}</span><button className="quiet" onClick={() => save({ extraModelDirs: settings.extraModelDirs.filter((d) => d !== dir) })}>Remove</button></li>)}</ul>
        <button onClick={() => void attempt(async () => { const dir = await api.chooseFolder('Choose a folder with models'); if (dir && !settings.extraModelDirs.includes(dir)) await api.updateSettings({ extraModelDirs: [...settings.extraModelDirs, dir] }) })}>Add a folder</button>
      </section>
      <section><h2>Pictures</h2>
        <label className="check"><input type="checkbox" checked={settings.embedSettings} onChange={(e) => save({ embedSettings: e.target.checked })} /><span>Save the description inside each file<small>Handy for later, but anyone you send the file to can read it. Turn off to keep it out of new files.</small></span></label>
      </section>
      <section><h2>Engine</h2>
        <p>{engine.phase === 'ready' ? `Running on ${engine.device}` : engine.phase === 'crashed' ? engine.error : 'Starting…'}</p>
        <label className="inline">Set up for <select value={settings.gpu} onChange={(e) => save({ gpu: e.target.value as GpuVendor | 'auto' })}>
          <option value="auto">what was found ({GPU_LABELS[hardware.vendor]})</option>{(Object.keys(GPU_LABELS) as GpuVendor[]).map((v) => <option key={v} value={v}>{GPU_LABELS[v]}</option>)}</select></label>
        <p className="hint">After changing this, or your graphics card, run setup again.</p>
        <div className="actions">
          <button onClick={() => void attempt(api.restartEngine)}>Restart</button><button onClick={() => void attempt(api.installEngine)}>Run setup again</button>
          <button onClick={() => void attempt(async () => setLog(await api.engineLog()))}>Show log</button>
        </div>
        <form className="token" onSubmit={(e) => { e.preventDefault(); save({ engineOptions: options }) }}>
          <label className="field">Extra ComfyUI options<input value={options} spellCheck={false} placeholder="--lowvram" onChange={(e) => setOptions(e.target.value)} /></label>
          <button disabled={options === settings.engineOptions}>Save</button>
        </form>
        <p className="hint">Leave this empty unless you know what you need. If the engine won't start afterwards, clear it.</p>
        <h3>Advanced ComfyUI view</h3>
        <p className="hint">Opens the full node editor in your browser, with the same models. Everything ComfyUI can do is there if you ever want it.</p>
        <button disabled={engine.phase !== 'ready'} onClick={() => void attempt(api.openAdvanced)}>Open ComfyUI</button>
      </section>
      <section><h2>Updates</h2>
        <p>You have version {state.version}.</p>
        {state.update.phase === 'unsupported' ? <p className="hint">This copy can't update itself. New versions are on the <button className="link" onClick={() => void attempt(() => api.openExternal('https://github.com/dreadcaptjames/easy-ai-images/releases/latest'))}>releases page</button>.</p> : <>
          <UpdateNotice inSettings />
          {(state.update.phase === 'idle' || state.update.phase === 'current' || state.update.phase === 'checking' || (state.update.phase === 'error' && !state.update.version)) && <div className="actions">
            <button disabled={state.update.phase === 'checking'} onClick={() => void attempt(api.checkForUpdate)}>{state.update.phase === 'checking' ? 'Checking…' : 'Check now'}</button>
            {state.update.phase === 'current' && <span>This is the newest version.</span>}
            {state.update.phase === 'error' && <span className="warn">{state.update.error}</span>}
          </div>}
          <label className="check"><input type="checkbox" checked={settings.checkForUpdates} onChange={(e) => save({ checkForUpdates: e.target.checked })} /><span>Look for new versions when the app starts<small>Asks GitHub once a day. Nothing is installed unless you say so.</small></span></label>
        </>}
      </section>
      <p className="hint">The app only contacts the internet to search, download models, run setup{settings.checkForUpdates ? ', and look for new versions' : ''}.</p>
      {log !== undefined && <Dialog title="Engine log" onClose={() => setLog(undefined)} wide><pre className="log">{log || 'Nothing yet.'}</pre><button onClick={() => void navigator.clipboard.writeText(log)}>Copy</button></Dialog>}
    </div>
  )
}
