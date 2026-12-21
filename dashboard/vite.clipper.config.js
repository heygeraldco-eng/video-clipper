// Builds only the clipper dashboard (clipper.html + src/clipper) into dist-clipper.
import { cpSync, renameSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const finish = {
  name: 'clipper-finish',
  closeBundle() {
    renameSync('dist-clipper/clipper.html', 'dist-clipper/index.html')
    cpSync('public/fonts', 'dist-clipper/fonts', { recursive: true })
    cpSync('public/fonts.css', 'dist-clipper/fonts.css')
  },
}

export default defineConfig({
  plugins: [react(), finish],
  publicDir: false,
  build: { outDir: 'dist-clipper', rollupOptions: { input: 'clipper.html' } },
})
