import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('bridge', {
  call: (name: string, args: unknown[]) => ipcRenderer.invoke('api', name, args),
  listen: (handler: (event: string, value: unknown) => void) => {
    ipcRenderer.on('event', (_event, name: string, value: unknown) => handler(name, value))
  }
})
