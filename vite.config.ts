import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  base: './',
  clearScreen: false,
  // The relay (server/) behind the dev server's own address, so that an invite link works in development too.
  server: {
    watch: { ignored: ['**/src-tauri/**'] },
    proxy: Object.fromEntries(['/rooms', '/ws'].map(path => [path, { target: process.env.SEENDER_RELAY ?? 'http://127.0.0.1:8787', ws: true }])),
  },
  test: { include: ['tests/**/*.test.ts'] },
})
