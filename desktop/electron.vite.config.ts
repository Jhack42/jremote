import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadEnv } from 'vite'
import { normalizeBackendUrl } from './src/shared/backendUrl'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const defaultBackendUrl = env.VITE_API_URL ? normalizeBackendUrl(env.VITE_API_URL) : ''
  const developmentMode = mode === 'development'

  return {
    main: {
      define: {
        __JREMOTE_DEFAULT_BACKEND_URL__: JSON.stringify(defaultBackendUrl),
        __JREMOTE_DEVELOPMENT_MODE__: JSON.stringify(developmentMode)
      }
    },
    preload: {},
    renderer: {
      resolve: {
        alias: { '@renderer': resolve('src/renderer/src') }
      },
      plugins: [react(), tailwindcss()]
    }
  }
})
