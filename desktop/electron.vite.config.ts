import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { loadEnv, type Plugin } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const configuredApiUrl = env.VITE_API_URL?.trim()
  if (!configuredApiUrl) {
    throw new Error('VITE_API_URL debe estar configurada para permitir conexiones del renderer.')
  }

  let apiUrl: URL
  try {
    apiUrl = new URL(configuredApiUrl)
  } catch {
    throw new Error('VITE_API_URL no contiene una URL válida.')
  }
  if (apiUrl.protocol !== 'http:' && apiUrl.protocol !== 'https:') {
    throw new Error('VITE_API_URL debe usar HTTP o HTTPS.')
  }
  if (apiUrl.username || apiUrl.password) {
    throw new Error('VITE_API_URL no debe incluir credenciales.')
  }

  const apiOrigin = apiUrl.origin
  const signalingOrigin =
    apiUrl.protocol === 'https:'
      ? apiOrigin.replace(/^https:/, 'wss:')
      : apiOrigin.replace(/^http:/, 'ws:')
  const cspPlugin: Plugin = {
    name: 'jremote-desktop-connect-csp',
    transformIndexHtml(html) {
      return html.replace('__JREMOTE_CONNECT_SOURCES__', `'self' ${apiOrigin} ${signalingOrigin}`)
    }
  }

  return {
    main: {},
    preload: {},
    renderer: {
      resolve: {
        alias: { '@renderer': resolve('src/renderer/src') }
      },
      plugins: [react(), cspPlugin]
    }
  }
})
