import { defineConfig } from 'vitest/config'
// Installs the real engine and makes a real picture. Slow, and needs several GB of disk.
export default defineConfig({ test: { include: ['tests/**/*.smoke.ts'], testTimeout: 60 * 60_000, hookTimeout: 60 * 60_000 } })
