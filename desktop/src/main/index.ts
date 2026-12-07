import { app, shell, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { execFile } from 'node:child_process'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { hostname } from 'os'
import { promisify } from 'node:util'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { autoUpdater } from 'electron-updater'
import icon from '../../resources/icon.png?asset'

const execFileAsync = promisify(execFile)

function getOperatingSystem(): 'Windows' | 'macOS' | 'Linux' | 'Unknown' {
  if (process.platform === 'win32') return 'Windows'
  if (process.platform === 'darwin') return 'macOS'
  if (process.platform === 'linux') return 'Linux'
  return 'Unknown'
}

function validateIpcSender(event: IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url
  if (!senderUrl) throw new Error('Solicitud IPC rechazada: no hay marco de origen.')
  const expectedFileUrl = pathToFileURL(join(__dirname, '../renderer/index.html')).href
  if (senderUrl === expectedFileUrl) return

  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (is.dev && rendererUrl && new URL(senderUrl).origin === new URL(rendererUrl).origin) return

  throw new Error('Solicitud IPC rechazada: origen no autorizado.')
}

function registerIpcHandlers(): void {
  ipcMain.handle('jremote:device-info', (event) => {
    validateIpcSender(event)
    return {
      name: hostname(),
      id: null,
      operatingSystem: getOperatingSystem(),
      agentStatus: 'not-installed',
      localAddress: null,
      agentVersion: null,
      appVersion: app.getVersion()
    }
  })

  ipcMain.handle('jremote:portal-revoke', async (event) => {
    validateIpcSender(event)
    if (process.platform !== 'linux') {
      throw new Error('La revocación del portal XDG solo está disponible en Linux.')
    }
    try {
      await execFileAsync('jremote-agent', ['portal', 'revoke'], { timeout: 10_000 })
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      throw new Error(`No se pudo revocar el permiso del portal: ${detail}`, { cause })
    }
  })

  ipcMain.handle('jremote:update-check', async (event) => {
    validateIpcSender(event)
    const result = await autoUpdater.checkForUpdates()
    return {
      updateAvailable: result?.isUpdateAvailable ?? false,
      version: result?.updateInfo.version
    }
  })

  ipcMain.handle('jremote:update-download', async (event) => {
    validateIpcSender(event)
    await autoUpdater.downloadUpdate()
  })

  ipcMain.handle('jremote:update-install', (event) => {
    validateIpcSender(event)
    autoUpdater.quitAndInstall()
  })
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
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
      sandbox: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    const url = new URL(details.url)
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      void shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.jremote.app')
  autoUpdater.autoDownload = false

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpcHandlers()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
