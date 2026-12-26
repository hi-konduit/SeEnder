import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  base: './',
  clearScreen: false,
  server: { watch: { ignored: ['**/src-tauri/**'] } },
  test: { include: ['tests/**/*.test.ts'] },
})
