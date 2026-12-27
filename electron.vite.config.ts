import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

// Hot reload needs inline scripts, which the page's security policy forbids in the real app.
const relaxPolicyInDev: Plugin = {
  name: 'relax-policy-in-dev', apply: 'serve',
  transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
}

export default defineConfig({
  main: {},
  // A sandboxed preload script has to be CommonJS.
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: { plugins: [react(), relaxPolicyInDev] }
})
