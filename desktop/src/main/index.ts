import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  net,
  protocol,
  safeStorage,
  session,
  type IpcMainInvokeEvent
} from 'electron'
import { execFile } from 'node:child_process'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hostname, networkInterfaces } from 'os'
import { promisify } from 'node:util'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { autoUpdater, type UpdateInfo } from 'electron-updater'
import icon from '../../resources/icon.png?asset'
import { AgentProcessManager } from './agentProcessManager'
import type { AgentEvent, UpdateInstallResult, UpdateState, User } from '../renderer/src/types'
import { normalizeBackendUrl } from '../shared/backendUrl'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'jremote',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  }
])

function getLocalIpv4Addresses(): string | null {
  const addresses = Object.values(networkInterfaces())
    .flatMap((interfaces) => interfaces ?? [])
    .filter((networkInterface) => networkInterface.family === 'IPv4' && !networkInterface.internal)
    .map((networkInterface) => networkInterface.address)
  return addresses.length ? addresses.join(', ') : null
}

const execFileAsync = promisify(execFile)
const hasSingleInstanceLock = app.requestSingleInstanceLock()
let mainWindow: BrowserWindow | null = null
let agentManager: AgentProcessManager | null = null
let isQuitting = false
let configuredBackendUrl = __JREMOTE_DEFAULT_BACKEND_URL__
let backendConfigError: string | null = null
let updateCheckPromise: Promise<void> | null = null
let updateDownloadPromise: Promise<void> | null = null
let lastUpdateCheckAt: number | null = null
const UPDATE_CHECK_COOLDOWN_MS = 60_000
let updateState: UpdateState = {
  sequence: 0,
  status: 'idle',
  currentVersion: app.getVersion(),
  platform: process.platform,
  architecture: process.arch,
  availableVersion: null,
  releaseNotes: null,
  downloadSize: null,
  lastCheckedAt: null,
  percent: null,
  bytesPerSecond: null,
  transferred: null,
  total: null,
  message: null
}
const authSessionPath = (): string => join(app.getPath('userData'), 'auth-session.bin')
const backendUrlPath = (): string => join(app.getPath('userData'), 'backend-url.txt')
let pendingOAuthDeepLink =
  process.argv.map(parseOAuthDeepLink).find((url): url is URL => url !== null) ?? null

if (hasSingleInstanceLock) {
  app.on('open-url', (event, url) => {
    event.preventDefault()
    queueOAuthDeepLink(url)
  })
  app.on('second-instance', (_event, commandLine) => {
    const url = commandLine
      .map(parseOAuthDeepLink)
      .find((candidate): candidate is URL => candidate !== null)
    if (url) queueOAuthDeepLink(url.toString())
    else mainWindow?.focus()
  })
} else {
  app.quit()
}

function parseOAuthDeepLink(value: string): URL | null {
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'jremote:' ||
      url.host !== 'app' ||
      url.pathname !== '/index.html' ||
      (!url.searchParams.has('oauth_code') && !url.searchParams.has('oauth_error'))
    ) {
      return null
    }
    return url
  } catch {
    return null
  }
}

function queueOAuthDeepLink(value: string): void {
  const url = parseOAuthDeepLink(value)
  if (!url) return
  if (!app.isReady()) {
    pendingOAuthDeepLink = url
    return
  }

  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  const target = is.dev && rendererUrl ? new URL(rendererUrl) : url
  if (is.dev && rendererUrl) target.search = url.search
  if (!mainWindow || mainWindow.isDestroyed()) createWindow(target.toString())
  else void mainWindow.loadURL(target.toString())
  mainWindow?.show()
  mainWindow?.focus()
}

function isTrustedRendererOrigin(origin: string | undefined): boolean {
  if (origin === 'jremote://app') return true
  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  return Boolean(is.dev && rendererUrl && origin === new URL(rendererUrl).origin)
}

function isJRemoteAppDocument(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'jremote:' &&
      url.host === 'app' &&
      url.pathname === '/index.html' &&
      url.username === '' &&
      url.password === ''
    )
  } catch {
    return false
  }
}

function updateUnsupportedReason(): string | null {
  if (!app.isPackaged)
    return 'Las actualizaciones solo están disponibles en la aplicación instalada.'
  if (process.platform === 'win32') return null
  if (process.platform === 'linux' && process.env.APPIMAGE) return null
  if (process.platform === 'linux') {
    return 'Las actualizaciones integradas de Linux requieren AppImage. Actualiza el paquete DEB manualmente o mediante el gestor de paquetes.'
  }
  return 'Las actualizaciones automáticas no están habilitadas para esta plataforma.'
}

function publishUpdateState(
  changes: Partial<Omit<UpdateState, 'sequence' | 'currentVersion' | 'platform' | 'architecture'>>
): void {
  updateState = {
    ...updateState,
    ...changes,
    sequence: updateState.sequence + 1,
    currentVersion: app.getVersion(),
    platform: process.platform,
    architecture: process.arch
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('jremote:update-state', updateState)
  }
}

function updateReleaseNotes(info: UpdateInfo): string | null {
  if (typeof info.releaseNotes === 'string') return info.releaseNotes.trim() || null
  if (!Array.isArray(info.releaseNotes)) return null
  const notes = info.releaseNotes
    .map(({ version, note }) =>
      typeof note === 'string' && note.trim()
        ? `${version ? `v${version}\n` : ''}${note.trim()}`
        : null
    )
    .filter((note): note is string => note !== null)
  return notes.length > 0 ? notes.join('\n\n') : null
}

function updateDownloadSize(info: UpdateInfo): number | null {
  const extension = process.platform === 'win32' ? '.exe' : '.appimage'
  const file = info.files.find(({ url }) =>
    url.split(/[?#]/, 1)[0].toLowerCase().endsWith(extension)
  )
  const size = file?.size
  return typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : null
}

function configureAutoUpdater(): void {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false

  autoUpdater.on('checking-for-update', () => {
    publishUpdateState({
      status: 'checking',
      availableVersion: null,
      releaseNotes: null,
      downloadSize: null,
      percent: null,
      bytesPerSecond: null,
      transferred: null,
      total: null,
      message: null
    })
  })
  autoUpdater.on('update-available', (info) => {
    publishUpdateState({
      status: 'update-available',
      availableVersion: info.version,
      releaseNotes: updateReleaseNotes(info),
      downloadSize: updateDownloadSize(info),
      lastCheckedAt: new Date().toISOString(),
      percent: null,
      bytesPerSecond: null,
      transferred: null,
      total: null,
      message: null
    })
  })
  autoUpdater.on('update-not-available', () => {
    publishUpdateState({
      status: 'up-to-date',
      availableVersion: null,
      releaseNotes: null,
      downloadSize: null,
      lastCheckedAt: new Date().toISOString(),
      percent: null,
      bytesPerSecond: null,
      transferred: null,
      total: null,
      message: null
    })
  })
  autoUpdater.on('download-progress', (progress) => {
    publishUpdateState({
      status: 'downloading',
      percent: Math.min(100, Math.max(0, progress.percent)),
      bytesPerSecond: progress.bytesPerSecond,
      transferred: progress.transferred,
      total: progress.total,
      message: null
    })
  })
  autoUpdater.on('update-downloaded', (info) => {
    publishUpdateState({
      status: 'downloaded',
      availableVersion: info.version,
      releaseNotes: updateReleaseNotes(info),
      downloadSize: updateDownloadSize(info),
      percent: 100,
      bytesPerSecond: 0,
      transferred: updateState.total,
      message: null
    })
  })
  autoUpdater.on('error', (error) => {
    const message = error.message || 'Error desconocido del actualizador.'
    console.error('[JRemote Desktop] Error del actualizador.', error)
    publishUpdateState({ status: 'error', message })
  })

  const unsupportedReason = updateUnsupportedReason()
  if (unsupportedReason) {
    publishUpdateState({ status: 'unsupported', message: unsupportedReason })
  }
}

async function checkForUpdates(): Promise<UpdateState> {
  const unsupportedReason = updateUnsupportedReason()
  if (unsupportedReason) {
    publishUpdateState({ status: 'unsupported', message: unsupportedReason })
    return updateState
  }
  if (updateCheckPromise) {
    await updateCheckPromise
    return updateState
  }
  const now = Date.now()
  if (lastUpdateCheckAt !== null && now - lastUpdateCheckAt < UPDATE_CHECK_COOLDOWN_MS) {
    return updateState
  }
  if (
    updateDownloadPromise ||
    updateState.status === 'downloading' ||
    updateState.status === 'downloaded' ||
    updateState.status === 'installing'
  ) {
    return updateState
  }

  const check = (async (): Promise<void> => {
    lastUpdateCheckAt = now
    publishUpdateState({
      status: 'checking',
      availableVersion: null,
      percent: null,
      bytesPerSecond: null,
      transferred: null,
      total: null,
      message: null
    })
    try {
      const result = await autoUpdater.checkForUpdates()
      publishUpdateState({
        status: result?.isUpdateAvailable ? 'update-available' : 'up-to-date',
        availableVersion: result?.isUpdateAvailable ? result.updateInfo.version : null,
        releaseNotes: result?.isUpdateAvailable ? updateReleaseNotes(result.updateInfo) : null,
        downloadSize: result?.isUpdateAvailable ? updateDownloadSize(result.updateInfo) : null,
        lastCheckedAt: new Date().toISOString(),
        message: null
      })
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      console.error('[JRemote Desktop] No se pudieron buscar actualizaciones.', cause)
      publishUpdateState({
        status: 'error',
        message,
        lastCheckedAt: new Date().toISOString()
      })
    }
  })()
  updateCheckPromise = check
  try {
    await check
  } finally {
    updateCheckPromise = null
  }
  return updateState
}

function registerSignalingAuthorization(): void {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['<all_urls>'] },
    (details, callback) => {
      const requestUrl = new URL(details.url)
      const requestProtocol =
        requestUrl.protocol === 'wss:' || requestUrl.protocol === 'https:'
          ? 'https:'
          : requestUrl.protocol === 'ws:' || requestUrl.protocol === 'http:'
            ? 'http:'
            : null
      const requestOrigin = `${requestProtocol}//${requestUrl.host}`
      const originHeader = Object.entries(details.requestHeaders).find(
        ([name]) => name.toLowerCase() === 'origin'
      )?.[1]
      if (
        details.resourceType !== 'webSocket' ||
        requestProtocol === null ||
        !/\/api\/jremote\/signaling\/[^/]+\/viewer$/.test(requestUrl.pathname) ||
        (!isTrustedRendererOrigin(details.initiatorOrigin) &&
          !isTrustedRendererOrigin(originHeader))
      ) {
        callback({ requestHeaders: details.requestHeaders })
        return
      }

      void loadPersistedAuthSession()
        .then((authSession) => {
          const requestHeaders = { ...details.requestHeaders }
          if (authSession?.accessToken && requestOrigin === authSession.apiOrigin) {
            for (const name of Object.keys(requestHeaders)) {
              if (name.toLowerCase() === 'authorization') delete requestHeaders[name]
            }
            requestHeaders.Authorization = `Bearer ${authSession.accessToken}`
          } else {
            console.error(
              '[JRemote Desktop] No se adjuntó el token a señalización: no hay sesión guardada o la URL del backend no coincide.'
            )
          }
          callback({ requestHeaders })
        })
        .catch((error: unknown) => {
          console.error(
            '[JRemote Desktop] No se pudo preparar la autenticación de señalización.',
            error
          )
          callback({ requestHeaders: details.requestHeaders })
        })
    }
  )
}

function registerProtocolClient(): void {
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient('jremote', process.execPath, [resolve(process.argv[1])])
  } else {
    app.setAsDefaultProtocolClient('jremote')
  }
}

function getOperatingSystem(): 'Windows' | 'macOS' | 'Linux' | 'Unknown' {
  if (process.platform === 'win32') return 'Windows'
  if (process.platform === 'darwin') return 'macOS'
  if (process.platform === 'linux') return 'Linux'
  return 'Unknown'
}

function validateIpcSender(event: IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url
  if (!senderUrl) throw new Error('Solicitud IPC rechazada: no hay marco de origen.')
  if (isJRemoteAppDocument(senderUrl)) return

  const parsedSenderUrl = new URL(senderUrl)
  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (is.dev && rendererUrl && parsedSenderUrl.origin === new URL(rendererUrl).origin) return

  throw new Error('Solicitud IPC rechazada: origen no autorizado.')
}

interface PersistedAuthSession {
  accessToken: string | null
  apiOrigin: string
  user: User
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPersistedAuthSession(value: unknown): value is PersistedAuthSession {
  if (!isRecord(value) || typeof value.apiOrigin !== 'string') return false
  let apiUrl: URL
  try {
    apiUrl = new URL(value.apiOrigin)
  } catch {
    return false
  }
  if (
    !['http:', 'https:'].includes(apiUrl.protocol) ||
    apiUrl.origin !== value.apiOrigin ||
    !(value.accessToken === null || typeof value.accessToken === 'string') ||
    !isRecord(value.user)
  ) {
    return false
  }
  return (
    typeof value.user.name === 'string' &&
    typeof value.user.email === 'string' &&
    typeof value.user.avatar === 'string'
  )
}

async function loadPersistedAuthSession(): Promise<PersistedAuthSession | null> {
  let encrypted: Buffer
  try {
    encrypted = await readFile(authSessionPath())
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('El almacenamiento cifrado de Electron no está disponible.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(safeStorage.decryptString(encrypted)) as unknown
  } catch (cause) {
    throw new Error('No se pudo descifrar la sesión guardada de JRemote.', { cause })
  }
  if (!isPersistedAuthSession(parsed)) {
    throw new Error('La sesión guardada de JRemote tiene un formato no válido.')
  }
  return parsed
}

async function loadConfiguredBackendUrl(): Promise<string> {
  try {
    return normalizeBackendUrl(await readFile(backendUrlPath(), 'utf8'))
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return __JREMOTE_DEFAULT_BACKEND_URL__
    }
    throw new Error('No se pudo cargar la URL guardada del backend.', { cause: error })
  }
}

async function persistBackendUrl(backendUrl: string): Promise<void> {
  const path = backendUrlPath()
  const temporaryPath = `${path}.tmp-${process.pid}`
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  try {
    await writeFile(temporaryPath, backendUrl, { mode: 0o600 })
    await chmod(temporaryPath, 0o600)
    await rename(temporaryPath, path)
  } catch (cause) {
    await rm(temporaryPath, { force: true })
    throw new Error('No se pudo guardar la URL del backend.', { cause })
  }
}

function contentSecurityPolicy(): string {
  const connectSources = ["'self'", 'ws:']
  if (configuredBackendUrl) {
    const backendUrl = new URL(configuredBackendUrl)
    connectSources.push(backendUrl.origin)
    backendUrl.protocol = backendUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    connectSources.push(backendUrl.origin)
  }
  return [
    "default-src 'self'",
    `connect-src ${connectSources.join(' ')}`,
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:"
  ].join('; ')
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
}

function registerAppProtocol(): void {
  const rendererRoot = resolve(__dirname, '../renderer')
  protocol.handle('jremote', async (request) => {
    const url = new URL(request.url)
    if (url.host !== 'app' || request.method !== 'GET') {
      return new Response('No encontrado.', { status: 404 })
    }

    let pathname: string
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      return new Response('Ruta no válida.', { status: 400 })
    }
    const filePath = resolve(rendererRoot, `.${pathname}`)
    if (filePath !== rendererRoot && !filePath.startsWith(`${rendererRoot}${sep}`)) {
      return new Response('Ruta no autorizada.', { status: 403 })
    }
    const response = await net.fetch(pathToFileURL(filePath).toString())
    if (pathname !== '/index.html') return response
    const headers = new Headers(response.headers)
    headers.set('Content-Security-Policy', contentSecurityPolicy())
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    })
  })
}

function registerIpcHandlers(): void {
  ipcMain.handle('jremote:backend-url-load', (event) => {
    validateIpcSender(event)
    return { url: configuredBackendUrl, error: backendConfigError }
  })

  ipcMain.handle('jremote:backend-url-save', async (event, value: unknown) => {
    validateIpcSender(event)
    const backendUrl = normalizeBackendUrl(value)
    const previousBackendUrl = configuredBackendUrl
    const manager = agentManager
    if (!manager) throw new Error('El gestor del agente todavía no está disponible.')

    if (backendUrl !== previousBackendUrl) await manager.updateBackendUrl(backendUrl)
    try {
      await persistBackendUrl(backendUrl)
    } catch (cause) {
      if (backendUrl !== previousBackendUrl) {
        try {
          await manager.updateBackendUrl(previousBackendUrl)
        } catch (rollbackCause) {
          const detail =
            rollbackCause instanceof Error ? rollbackCause.message : String(rollbackCause)
          throw new Error(`No se pudo guardar la URL nueva ni restaurar la anterior: ${detail}`, {
            cause: rollbackCause
          })
        }
      }
      throw cause
    }

    configuredBackendUrl = backendUrl
    backendConfigError = null
    return backendUrl
  })

  ipcMain.handle('jremote:auth-session-load', async (event) => {
    validateIpcSender(event)
    return loadPersistedAuthSession()
  })

  ipcMain.handle('jremote:auth-session-save', async (event, value: unknown) => {
    validateIpcSender(event)
    if (!isPersistedAuthSession(value)) {
      throw new Error('No se puede guardar una sesión de JRemote con datos no válidos.')
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('El almacenamiento cifrado de Electron no está disponible.')
    }
    const path = authSessionPath()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 })
    await chmod(path, 0o600)
  })

  ipcMain.handle('jremote:auth-session-clear', async (event) => {
    validateIpcSender(event)
    await rm(authSessionPath(), { force: true })
    for (const name of ['LUNA_SESSION', 'auth_token']) {
      const cookies = await session.defaultSession.cookies.get({ name })
      for (const cookie of cookies) {
        if (!cookie.domain)
          throw new Error(`No se pudo borrar la cookie ${cookie.name}: falta el dominio.`)
        const cookieUrl = `${cookie.secure ? 'https' : 'http'}://${cookie.domain.replace(/^\./, '')}${cookie.path}`
        await session.defaultSession.cookies.remove(cookieUrl, cookie.name)
      }
    }
  })

  ipcMain.handle('jremote:device-info', (event) => {
    validateIpcSender(event)
    const agent = agentManager?.snapshot()
    const agentStatus =
      agent?.status === 'running'
        ? 'connected'
        : agent?.status === 'stopped'
          ? 'disconnected'
          : agent?.status === 'unavailable'
            ? 'not-installed'
            : agent?.status === 'incompatible'
              ? 'incompatible'
              : agent?.status === 'error'
                ? 'error'
                : agent?.status === 'starting'
                  ? 'starting'
                  : 'unknown'
    return {
      name: agent?.deviceInfo?.hostname ?? hostname(),
      id: agent?.deviceInfo?.deviceId ?? null,
      operatingSystem: getOperatingSystem(),
      osVersion: agent?.deviceInfo?.osVersion ?? null,
      agentStatus,
      localAddress: getLocalIpv4Addresses(),
      agentVersion: agent?.version ?? null,
      agentDiagnostic: agent?.error ?? agent?.diagnostic ?? null,
      appVersion: app.getVersion()
    }
  })

  ipcMain.handle('jremote:agent-state', (event) => {
    validateIpcSender(event)
    return agentManager?.snapshot() ?? null
  })

  ipcMain.handle('jremote:wallpaper-local', async (event) => {
    validateIpcSender(event)
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    return agentManager.getLocalWallpaper()
  })

  ipcMain.handle('jremote:wallpaper-load', async (event, deviceId: unknown) => {
    validateIpcSender(event)
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    if (typeof deviceId !== 'string') throw new Error('El ID del equipo no es válido.')
    return agentManager.loadWallpaper(deviceId)
  })

  ipcMain.handle(
    'jremote:wallpaper-save',
    async (event, deviceId: unknown, jpegBase64: unknown) => {
      validateIpcSender(event)
      if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
      if (typeof deviceId !== 'string' || typeof jpegBase64 !== 'string') {
        throw new Error('Los datos del fondo recibido no son válidos.')
      }
      await agentManager.saveWallpaper(deviceId, jpegBase64)
    }
  )

  ipcMain.handle('jremote:agent-start', async (event) => {
    validateIpcSender(event)
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    await agentManager.start()
    return agentManager.snapshot()
  })

  ipcMain.handle('jremote:agent-stop', async (event) => {
    validateIpcSender(event)
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    await agentManager.stop()
    return agentManager.snapshot()
  })

  ipcMain.handle('jremote:agent-enroll', async (event, token: unknown) => {
    validateIpcSender(event)
    if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
      throw new Error('La credencial inicial del agente no es válida.')
    }
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    await agentManager.enroll(token)
  })

  ipcMain.handle('jremote:agent-remote-access-set', async (event, allowed: unknown) => {
    validateIpcSender(event)
    if (typeof allowed !== 'boolean') {
      throw new Error('El permiso de acceso remoto no es válido.')
    }
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    await agentManager.setRemoteAccessAllowed(allowed)
    return agentManager.snapshot()
  })

  ipcMain.handle('jremote:lan-identity', async (event) => {
    validateIpcSender(event)
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    return agentManager.getLanIdentity()
  })

  ipcMain.handle('jremote:lan-sign-message', async (event, message: unknown) => {
    validateIpcSender(event)
    if (typeof message !== 'string' || message.length === 0 || message.length > 256 * 1024) {
      throw new Error('El mensaje de señalización LAN no es válido.')
    }
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    return agentManager.signLanMessage(message)
  })

  ipcMain.handle(
    'jremote:lan-session-response',
    async (event, sessionId: unknown, allowed: unknown) => {
      validateIpcSender(event)
      if (typeof sessionId !== 'string' || !isUuid(sessionId) || typeof allowed !== 'boolean') {
        throw new Error('La respuesta a la solicitud LAN no es válida.')
      }
      if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
      await agentManager.respondToLanSession(sessionId, allowed)
    }
  )

  ipcMain.handle(
    'jremote:lan-control-response',
    async (event, sessionId: unknown, allowed: unknown) => {
      validateIpcSender(event)
      if (typeof sessionId !== 'string' || !isUuid(sessionId) || typeof allowed !== 'boolean') {
        throw new Error('La respuesta al control remoto LAN no es válida.')
      }
      if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
      await agentManager.respondToLanControl(sessionId, allowed)
    }
  )

  ipcMain.handle('jremote:portal-revoke', async (event) => {
    validateIpcSender(event)
    if (process.platform !== 'linux') {
      throw new Error('La revocación del portal XDG solo está disponible en Linux.')
    }
    if (!agentManager) throw new Error('El gestor del agente todavía no está disponible.')
    try {
      await execFileAsync(agentManager.getExecutablePath(), ['portal', 'revoke'], {
        timeout: 10_000
      })
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      throw new Error(`No se pudo revocar el permiso del portal: ${detail}`, { cause })
    }
  })

  ipcMain.handle('jremote:update-state', (event) => {
    validateIpcSender(event)
    return updateState
  })

  ipcMain.handle('jremote:update-check', async (event) => {
    validateIpcSender(event)
    return checkForUpdates()
  })

  ipcMain.handle('jremote:update-download', async (event) => {
    validateIpcSender(event)
    const unsupportedReason = updateUnsupportedReason()
    if (unsupportedReason) {
      publishUpdateState({ status: 'unsupported', message: unsupportedReason })
      throw new Error(unsupportedReason)
    }
    if (updateDownloadPromise) {
      await updateDownloadPromise
      return
    }
    if (
      updateState.status !== 'update-available' &&
      !(updateState.status === 'error' && updateState.availableVersion)
    ) {
      throw new Error('No hay una actualización disponible para descargar.')
    }

    publishUpdateState({
      status: 'downloading',
      percent: 0,
      bytesPerSecond: 0,
      transferred: 0,
      total: null,
      message: null
    })
    const download = (async (): Promise<void> => {
      try {
        await autoUpdater.downloadUpdate()
        if (updateState.status !== 'downloaded') {
          publishUpdateState({
            status: 'downloaded',
            percent: 100,
            availableVersion: updateState.availableVersion,
            message: null
          })
        }
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        console.error('[JRemote Desktop] No se pudo descargar la actualización.', cause)
        publishUpdateState({ status: 'error', message })
        throw new Error(`No se pudo descargar la actualización: ${message}`, { cause })
      }
    })()
    updateDownloadPromise = download
    try {
      await download
    } finally {
      updateDownloadPromise = null
    }
  })

  ipcMain.handle(
    'jremote:update-install',
    async (event, allowActiveSessions: unknown): Promise<UpdateInstallResult> => {
      validateIpcSender(event)
      if (typeof allowActiveSessions !== 'boolean') {
        throw new Error('La confirmación de sesiones activas no es válida.')
      }
      const unsupportedReason = updateUnsupportedReason()
      if (unsupportedReason) {
        throw new Error(unsupportedReason)
      }
      if (updateState.status !== 'downloaded') {
        throw new Error('La actualización todavía no está lista para instalarse.')
      }
      publishUpdateState({
        status: 'installing',
        message: 'Cerrando el agente antes de aplicar la actualización.'
      })
      let activeSessionCount: number
      try {
        activeSessionCount = (await agentManager?.stopForUpdate(allowActiveSessions)) ?? 0
        if (activeSessionCount > 0 && !allowActiveSessions) {
          publishUpdateState({
            status: 'downloaded',
            message: `Hay ${activeSessionCount} sesiones entrantes activas. Confirma su cierre para instalar.`
          })
          return { status: 'confirmation-required', activeSessionCount, source: 'agent' }
        }
      } catch (cause) {
        let message = cause instanceof Error ? cause.message : String(cause)
        if (agentManager?.snapshot().status === 'stopped') {
          try {
            await agentManager.start()
          } catch (restartCause) {
            const restartMessage =
              restartCause instanceof Error ? restartCause.message : String(restartCause)
            message += ` No se pudo reiniciar el agente: ${restartMessage}`
          }
        }
        publishUpdateState({
          status: 'downloaded',
          message: `No se puede instalar hasta detener el agente: ${message}`
        })
        throw new Error(`No se pudo detener JRemote Agent antes de actualizar: ${message}`, {
          cause
        })
      }

      isQuitting = true
      try {
        autoUpdater.quitAndInstall()
        return { status: 'installing', activeSessionCount, source: 'agent' }
      } catch (cause) {
        isQuitting = false
        let message = cause instanceof Error ? cause.message : String(cause)
        try {
          await agentManager?.start()
        } catch (restartCause) {
          const restartMessage =
            restartCause instanceof Error ? restartCause.message : String(restartCause)
          message += ` No se pudo reiniciar el agente: ${restartMessage}`
        }
        publishUpdateState({ status: 'downloaded', message })
        throw new Error(`No se pudo iniciar la instalación: ${message}`, { cause })
      }
    }
  )
}

function createWindow(initialUrl?: string): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 760,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      allowRunningInsecureContent: true,
      sandbox: true
    }
  })
  mainWindow = window

  window.on('ready-to-show', () => {
    window.show()
  })
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null
    }
  })

  window.webContents.setWindowOpenHandler((details) => {
    const url = new URL(details.url)
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      void shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  const targetUrl = initialUrl ?? (is.dev && rendererUrl ? rendererUrl : 'jremote://app/index.html')
  void window.loadURL(targetUrl).catch((error: unknown) => {
    console.error('[JRemote Desktop] No se pudo cargar el renderer.', error)
  })
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return
  electronApp.setAppUserModelId('com.jremote.app')
  configureAutoUpdater()
  registerProtocolClient()
  try {
    configuredBackendUrl = await loadConfiguredBackendUrl()
  } catch (error) {
    backendConfigError =
      error instanceof Error ? error.message : 'No se pudo cargar la URL guardada del backend.'
    console.error('[JRemote Desktop] Error al cargar la configuración del backend.', error)
  }
  agentManager = new AgentProcessManager({
    executablePath: join(
      app.isPackaged ? process.resourcesPath : app.getAppPath(),
      app.isPackaged
        ? `bin/jremote-agent${process.platform === 'win32' ? '.exe' : ''}`
        : `resources/bin/jremote-agent${process.platform === 'win32' ? '.exe' : ''}`
    ),
    backendUrl: configuredBackendUrl,
    developmentMode: __JREMOTE_DEVELOPMENT_MODE__,
    userDataPath: app.getPath('userData'),
    onEvent: (event: AgentEvent) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send('jremote:agent-event', event)
      }
    }
  })

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpcHandlers()
  registerSignalingAuthorization()
  registerAppProtocol()
  void agentManager.start().catch((error: unknown) => {
    console.error('[JRemote Desktop] No se pudo iniciar JRemote Agent.', error)
  })
  createWindow(pendingOAuthDeepLink ? getDeepLinkTarget(pendingOAuthDeepLink) : undefined)
  pendingOAuthDeepLink = null
  if (app.isPackaged) void checkForUpdates()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  app.on('before-quit', (event) => {
    const manager = agentManager
    if (!manager || isQuitting) return
    event.preventDefault()
    isQuitting = true
    void manager
      .setRemoteAccessAllowed(false)
      .catch((error: unknown) => {
        console.error(
          '[JRemote Desktop] No se pudo confirmar la revocación del acceso remoto.',
          error
        )
      })
      .then(() => manager.stop())
      .catch((error: unknown) => {
        console.error('[JRemote Desktop] No se pudo detener correctamente JRemote Agent.', error)
      })
      .finally(() => app.quit())
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

function getDeepLinkTarget(url: URL): string {
  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (!is.dev || !rendererUrl) return url.toString()
  const target = new URL(rendererUrl)
  target.search = url.search
  return target.toString()
}
