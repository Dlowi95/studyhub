import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'url'
import process from 'node:process'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const PDFJS_ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm']
const PDFJS_MIME_TYPES = {
  '.wasm': 'application/wasm',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
}

function pdfjsAssetsPlugin() {
  const sourceRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist')
  let outDir = path.resolve(__dirname, 'dist')

  return {
    name: 'pdfjs-static-assets',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0].replace(/^\/+/, '')
        const [topDir] = cleanUrl.split('/')
        if (!PDFJS_ASSET_DIRS.includes(topDir)) {
          next()
          return
        }

        const candidate = path.resolve(sourceRoot, cleanUrl)
        if (!candidate.startsWith(sourceRoot + path.sep) || !fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
          next()
          return
        }

        const ext = path.extname(candidate).toLowerCase()
        res.setHeader('Content-Type', PDFJS_MIME_TYPES[ext] || 'application/octet-stream')
        fs.createReadStream(candidate).pipe(res)
      })
    },
    closeBundle() {
      const targetRoot = path.join(outDir, 'pdfjs')
      for (const dir of PDFJS_ASSET_DIRS) {
        const src = path.join(sourceRoot, dir)
        if (fs.existsSync(src)) {
          fs.cpSync(src, path.join(targetRoot, dir), { recursive: true })
        }
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), pdfjsAssetsPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    proxy: {
      "/api": {
        target: process.env.API_PROXY_TARGET || "http://127.0.0.1:5000",
        changeOrigin: true,
      },
      "/uploads": {
        target: process.env.API_PROXY_TARGET || "http://127.0.0.1:5000",
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('recharts')) {
              return 'vendor-charts';
            }
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (id.includes('react') || id.includes('react-dom') || id.includes('react-router-dom')) {
              return 'vendor-react';
            }
            if (id.includes('@radix-ui')) {
              return 'vendor-ui';
            }
          }
        },
      },
    },
    chunkSizeWarningLimit: 650,
  },
})

