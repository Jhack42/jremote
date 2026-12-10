import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { access, appendFile, mkdir, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import type {
  AgentBackendState,
  AgentAuthenticationStatus,
  AgentEvent,
  AgentProcessStatus,
  AgentSystemInfo,
  BackendConnectionStatus,
  DeviceRegistrationStatus,
  LanDiscoveryStatus
} from '../renderer/src/types'

const PROTOCOL_VERSION = 3
const MAX_PROTOCOL_LINE_LENGTH = 1024 * 1024
const MAX_RESTART_ATTEMPTS = 3
const MAX_RECENT_DIAGNOSTICS = 30
const MAX_DIAGNOSTIC_LENGTH = 2000
const MAX_WALLPAPER_BASE64_LENGTH = 256 * 1024

type AgentCommand =
  | 'status'
  | 'version'
  | 'device-info'
  | 'wallpaper-local'
  | 'wallpaper-load'
  | 'wallpaper-save'
  | 'enroll'
  | 'set-remote-access'
  | 'lan-identity'
  | 'lan-sign-message'
  | 'lan-session-response'
  | 'lan-control-response'
  | 'shutdown'

interface AgentResponse {
  id: string
  ok: boolean
  result?: unknown
  error?: { message: string; code?: string; activeSessionCount?: number }
}

interface PendingRequest {
  resolve: (response: AgentResponse) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

export interface AgentProcessSnapshot {
  status: AgentProcessStatus
  version: string | null
  protocolVersion: number | null
  deviceInfo: AgentSystemInfo | null
  diagnostic: string | null
  diagnostics: string[]
  remoteAccessAllowed: boolean
  error: string | null
  backendState: AgentBackendState
  lanDiscoveryStatus: LanDiscoveryStatus
}

export class ActiveAgentSessionsError extends Error {
  constructor(readonly activeSessionCount: number) {
    super(
      `Hay ${activeSessionCount} sesiones remotas activas. Confirma su cierre antes de actualizar.`
    )
    this.name = 'ActiveAgentSessionsError'
  }
}

interface AgentProcessManagerOptions {
  executablePath: string
  userDataPath: string
  backendUrl: string
  developmentMode: boolean
  onEvent: (event: AgentEvent) => void
}

export class AgentProcessManager {
  private readonly executablePath: string
  private readonly userDataPath: string
  private backendUrl: string
  private readonly developmentMode: boolean
  private readonly onEvent: (event: AgentEvent) => void
  private child: ChildProcessWithoutNullStreams | null = null
  private status: AgentProcessStatus = 'stopped'
  private version: string | null = null
  private protocolVersion: number | null = null
  private deviceInfo: AgentSystemInfo | null = null
  private diagnostic: string | null = null
  private diagnostics: string[] = []
  private remoteAccessAllowed = false
  private error: string | null = null
  private backendState: AgentBackendState = {
    connection: 'CONNECTING',
    authentication: 'CHECKING',
    deviceRegistration: 'UNKNOWN'
  }
  private lanDiscoveryStatus: LanDiscoveryStatus = 'CONNECTING'
  private outputBuffer = ''
  private requestSequence = 0
  private readonly pendingRequests = new Map<string, PendingRequest>()
  private restartAttempts = 0
  private restartTimer: NodeJS.Timeout | null = null
  private stopping = false

  constructor(options: AgentProcessManagerOptions) {
    this.executablePath = options.executablePath
    this.userDataPath = options.userDataPath
    this.backendUrl = options.backendUrl
    this.developmentMode = options.developmentMode
    this.onEvent = options.onEvent
  }

  getExecutablePath(): string {
    return this.executablePath
  }

  async updateBackendUrl(backendUrl: string): Promise<void> {
    if (backendUrl === this.backendUrl) return
    const previousBackendUrl = this.backendUrl
    const wasRunning = Boolean(this.child && this.child.exitCode === null && !this.child.killed)

    if (wasRunning) {
      const activeSessionCount = await this.stopForUpdate(false)
      if (activeSessionCount > 0) throw new ActiveAgentSessionsError(activeSessionCount)
    }
    this.backendUrl = backendUrl
    if (!wasRunning) return

    try {
      await this.start()
    } catch (cause) {
      this.backendUrl = previousBackendUrl
      try {
        await this.start()
      } catch (rollbackCause) {
        const detail =
          rollbackCause instanceof Error ? rollbackCause.message : String(rollbackCause)
        throw new Error(
          `No se pudo iniciar el agente con el nuevo backend ni restaurar el anterior: ${detail}`,
          { cause: rollbackCause }
        )
      }
      throw cause
    }
  }

  snapshot(): AgentProcessSnapshot {
    return {
      status: this.status,
      version: this.version,
      protocolVersion: this.protocolVersion,
      deviceInfo: this.deviceInfo,
      diagnostic: this.diagnostic,
      diagnostics: [...this.diagnostics],
      remoteAccessAllowed: this.remoteAccessAllowed,
      error: this.error,
      backendState: this.backendState,
      lanDiscoveryStatus: this.lanDiscoveryStatus
    }
  }

  async start(): Promise<void> {
    if (this.child && this.child.exitCode === null && !this.child.killed) return
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    this.stopping = false
    await this.verifyExecutable()

    this.backendState = {
      connection: 'CONNECTING',
      authentication: 'CHECKING',
      deviceRegistration: 'UNKNOWN'
    }
    this.lanDiscoveryStatus = 'CONNECTING'
    this.status = 'starting'
    this.error = null
    this.remoteAccessAllowed = false
    this.publish({ type: 'status', status: this.status })
    const child = spawn(this.executablePath, ['desktop'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        JREMOTE_BACKEND_URL: this.backendUrl,
        JREMOTE_DEVELOPMENT_MODE: this.developmentMode ? 'true' : 'false',
        JREMOTE_ALLOW_INSECURE_HTTP: this.backendUrl.startsWith('http://') ? 'true' : 'false'
      }
    })
    this.child = child
    this.outputBuffer = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.readProtocolOutput(child, chunk))
    child.stderr.on('data', (chunk: string) => this.readLogOutput(chunk))
    child.once('error', (cause) => {
      const message = `No se pudo iniciar JRemote Agent: ${cause.message}`
      this.status = 'error'
      this.error = message
      this.record('error', message)
      this.publish({ type: 'error', status: 'error', message })
    })
    child.once('exit', (code, signal) => {
      this.handleExit(child, code, signal)
    })
    child.once('spawn', () => {
      void this.initializeProtocol(child).catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause)
        this.diagnostic = message
        this.record('error', `No se pudo completar el protocolo del agente: ${message}`)
        this.publish({ type: 'error', message })
      })
    })
  }

  async getLocalWallpaper(): Promise<string | null> {
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('JRemote Agent no está disponible para leer el fondo local.')
    }
    const response = await this.request(child, 'wallpaper-local', { timeoutMs: 15_000 })
    return parseWallpaperResult(response.result)
  }

  async getLanIdentity(): Promise<{ fingerprint: string; publicKey: string }> {
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('JRemote Agent no está disponible para leer su identidad LAN.')
    }
    const response = await this.request(child, 'lan-identity')
    const result = asRecord(response.result)
    if (
      typeof result?.fingerprint !== 'string' ||
      !/^[\da-f]{64}$/i.test(result.fingerprint) ||
      typeof result.publicKey !== 'string'
    ) {
      throw new Error('JRemote Agent devolvió una identidad LAN no válida.')
    }
    return { fingerprint: result.fingerprint, publicKey: result.publicKey }
  }

  async signLanMessage(message: string): Promise<{
    fingerprint: string
    publicKey: string
    signature: string
  }> {
    if (!message || message.length > 256 * 1024) {
      throw new Error('El mensaje de señalización LAN supera el tamaño permitido.')
    }
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('JRemote Agent no está disponible para firmar la señalización LAN.')
    }
    const response = await this.request(child, 'lan-sign-message', {
      message,
      timeoutMs: 10_000
    })
    const result = asRecord(response.result)
    if (
      typeof result?.fingerprint !== 'string' ||
      !/^[\da-f]{64}$/i.test(result.fingerprint) ||
      typeof result.publicKey !== 'string' ||
      typeof result.signature !== 'string'
    ) {
      throw new Error('JRemote Agent devolvió una firma LAN no válida.')
    }
    return {
      fingerprint: result.fingerprint,
      publicKey: result.publicKey,
      signature: result.signature
    }
  }

  async respondToLanSession(sessionId: string, allowed: boolean): Promise<void> {
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('JRemote Agent no está disponible para responder la solicitud LAN.')
    }
    await this.request(child, 'lan-session-response', { sessionId, allowed })
  }

  async respondToLanControl(sessionId: string, allowed: boolean): Promise<void> {
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('JRemote Agent no está disponible para responder el permiso de control LAN.')
    }
    await this.request(child, 'lan-control-response', { sessionId, allowed })
  }

  async loadWallpaper(deviceId: string): Promise<string | null> {
    validateWallpaperDeviceId(deviceId)
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('JRemote Agent no está disponible para leer el fondo guardado.')
    }
    const response = await this.request(child, 'wallpaper-load', {
      deviceId,
      timeoutMs: 10_000
    })
    return parseWallpaperResult(response.result)
  }

  async saveWallpaper(deviceId: string, jpegBase64: string): Promise<void> {
    validateWallpaperDeviceId(deviceId)
    if (
      jpegBase64.length === 0 ||
      jpegBase64.length > MAX_WALLPAPER_BASE64_LENGTH ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(jpegBase64)
    ) {
      throw new Error('La imagen de fondo codificada no es válida.')
    }
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('JRemote Agent no está disponible para guardar el fondo recibido.')
    }
    const response = await this.request(child, 'wallpaper-save', {
      deviceId,
      jpegBase64,
      timeoutMs: 15_000
    })
    const result = asRecord(response.result)
    if (result?.saved !== true) throw new Error('El agente no confirmó el guardado del fondo.')
  }

  async enroll(token: string): Promise<void> {
    await this.start()
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('JRemote Agent no está disponible para vincularse.')
    }
    await this.request(child, 'enroll', { token, timeoutMs: 20_000 })
  }

  async setRemoteAccessAllowed(allowed: boolean): Promise<void> {
    if (allowed && this.backendState.authentication !== 'REGISTERED') {
      throw new Error('Vincula el agente antes de autorizar el acceso remoto a este equipo.')
    }
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      if (!allowed) {
        this.remoteAccessAllowed = false
        return
      }
      throw new Error('JRemote Agent no está disponible para autorizar el acceso remoto.')
    }
    if (allowed && this.remoteAccessAllowed) return

    try {
      await this.request(child, 'set-remote-access', { remoteAccessAllowed: allowed })
      this.remoteAccessAllowed = allowed
    } catch (cause) {
      this.remoteAccessAllowed = false
      if (allowed) {
        try {
          await this.request(child, 'set-remote-access', { remoteAccessAllowed: false })
        } catch (revokeCause) {
          try {
            await this.stop()
          } catch (stopCause) {
            const detail = stopCause instanceof Error ? stopCause.message : String(stopCause)
            throw new Error(
              `No se pudo confirmar ni la autorización ni la revocación del acceso remoto, y tampoco se pudo detener el agente: ${detail}`,
              { cause: stopCause }
            )
          }
          const grantDetail = cause instanceof Error ? cause.message : String(cause)
          const revokeDetail =
            revokeCause instanceof Error ? revokeCause.message : String(revokeCause)
          throw new Error(
            `No se pudo confirmar la autorización ni su revocación; se detuvo el agente. Autorización: ${grantDetail}. Revocación: ${revokeDetail}`,
            { cause: revokeCause }
          )
        }
        throw cause
      }
      try {
        await this.stop()
      } catch (stopCause) {
        const detail = stopCause instanceof Error ? stopCause.message : String(stopCause)
        throw new Error(
          `No se pudo revocar el permiso remoto y tampoco se pudo detener el agente: ${detail}`,
          { cause: stopCause }
        )
      }
      const detail = cause instanceof Error ? cause.message : String(cause)
      throw new Error(
        `No se pudo confirmar la revocación del permiso remoto; se detuvo el agente: ${detail}`,
        { cause }
      )
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const child = this.child
    if (!child || child.exitCode !== null) {
      this.status = 'stopped'
      this.publish({ type: 'status', status: this.status })
      return
    }
    this.status = 'stopping'
    this.publish({ type: 'status', status: this.status })
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.record('warn', 'El agente no terminó tras SIGTERM; se enviará SIGKILL.')
        child.kill('SIGKILL')
        const forceTimeout = setTimeout(() => {
          reject(new Error('JRemote Agent no terminó después de SIGKILL.'))
        }, 2000)
        child.once('exit', () => {
          clearTimeout(forceTimeout)
          resolve()
        })
      }, 5000)
      child.once('exit', () => {
        clearTimeout(timeout)
        resolve()
      })
      child.kill('SIGTERM')
    })
  }

  async stopForUpdate(allowActiveSessions: boolean): Promise<number> {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const child = this.child
    if (!child || child.exitCode !== null) {
      this.status = 'stopped'
      this.publish({ type: 'status', status: this.status })
      return 0
    }

    this.stopping = true
    this.status = 'stopping'
    this.publish({ type: 'status', status: this.status })
    let shutdownAcknowledged = false
    try {
      const response = await this.request(child, 'shutdown', { allowActiveSessions })
      const result = asRecord(response.result)
      if (result?.status !== 'stopping' || !isNonNegativeSafeInteger(result.activeSessionCount)) {
        throw new Error('El agente respondió con un resultado de cierre no válido.')
      }
      shutdownAcknowledged = true
      await new Promise<void>((resolve, reject) => {
        let timeout: NodeJS.Timeout | null = null
        const onExit = (): void => {
          if (timeout) clearTimeout(timeout)
          resolve()
        }
        timeout = setTimeout(() => {
          child.removeListener('exit', onExit)
          reject(new Error('JRemote Agent no terminó después del cierre controlado.'))
        }, 10_000)
        child.once('exit', onExit)
        if (child.exitCode !== null) onExit()
      })
      return result.activeSessionCount
    } catch (cause) {
      if (cause instanceof ActiveAgentSessionsError && !allowActiveSessions) {
        this.stopping = false
        if (this.child === child) {
          this.status = 'running'
          this.publish({ type: 'status', status: this.status })
        }
        return cause.activeSessionCount
      }
      if (!shutdownAcknowledged) {
        this.stopping = false
        if (this.child === child) {
          this.status = 'running'
          this.publish({ type: 'status', status: this.status })
        }
      }
      throw cause
    }
  }

  private async verifyExecutable(): Promise<void> {
    try {
      const binary = await stat(this.executablePath)
      if (!binary.isFile()) throw new Error('La ruta del agente no es un archivo.')
      await access(this.executablePath, constants.X_OK)
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      this.status = 'unavailable'
      this.error = `No se encuentra el agente incluido o no tiene permisos de ejecución: ${detail}`
      this.record('error', this.error)
      this.publish({ type: 'error', status: this.status, message: this.error })
      throw new Error(this.error, { cause })
    }
  }

  private async initializeProtocol(child: ChildProcessWithoutNullStreams): Promise<void> {
    const [versionResponse, deviceResponse, statusResponse] = await Promise.all([
      this.request(child, 'version'),
      this.request(child, 'device-info'),
      this.request(child, 'status')
    ])
    const version = asRecord(versionResponse.result)
    const device = asRecord(deviceResponse.result)
    const status = asRecord(statusResponse.result)
    if (
      typeof version?.version !== 'string' ||
      typeof version.protocolVersion !== 'number' ||
      !isAgentSystemInfo(device) ||
      (status?.status !== 'starting' && status?.status !== 'running')
    ) {
      throw new Error(
        'El agente respondió con información incompatible con el protocolo JSON Lines.'
      )
    }
    this.version = version.version
    this.protocolVersion = version.protocolVersion
    this.deviceInfo = device
    this.publish({
      type: 'version',
      message: `JRemote Agent ${this.version} (protocolo ${this.protocolVersion})`,
      data: { version: this.version, protocolVersion: this.protocolVersion }
    })
    this.publish({ type: 'device', data: device })
    if (this.protocolVersion !== PROTOCOL_VERSION) {
      this.status = 'incompatible'
      this.error = `Versión incompatible del protocolo del agente (${this.protocolVersion}); Desktop requiere ${PROTOCOL_VERSION}.`
      this.record('error', this.error)
      this.publish({ type: 'error', status: this.status, message: this.error })
      await this.stop()
      this.status = 'incompatible'
      return
    }
    if (status.status === 'running') {
      this.status = 'running'
      this.publish({ type: 'status', status: this.status })
    }
  }

  private request(
    child: ChildProcessWithoutNullStreams,
    command: AgentCommand,
    options?: {
      allowActiveSessions?: boolean
      remoteAccessAllowed?: boolean
      token?: string
      message?: string
      deviceId?: string
      jpegBase64?: string
      sessionId?: string
      allowed?: boolean
      timeoutMs?: number
    }
  ): Promise<AgentResponse> {
    const id = `desktop-${++this.requestSequence}`
    return new Promise<AgentResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(new Error(`El agente no respondió al comando ${command}.`))
      }, options?.timeoutMs ?? 5000)
      this.pendingRequests.set(id, { resolve, reject, timeout })
      child.stdin.write(
        `${JSON.stringify({
          type: 'request',
          id,
          command,
          ...(options?.allowActiveSessions !== undefined
            ? { allowActiveSessions: options.allowActiveSessions }
            : {}),
          ...(options?.remoteAccessAllowed !== undefined
            ? { remoteAccessAllowed: options.remoteAccessAllowed }
            : {}),
          ...(options?.token ? { token: options.token } : {}),
          ...(options?.message ? { message: options.message } : {}),
          ...(options?.deviceId ? { deviceId: options.deviceId } : {}),
          ...(options?.jpegBase64 ? { jpegBase64: options.jpegBase64 } : {}),
          ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
          ...(options?.allowed !== undefined ? { allowed: options.allowed } : {})
        })}\n`,
        (cause) => {
          if (!cause) return
          clearTimeout(timeout)
          this.pendingRequests.delete(id)
          reject(new Error(`No se pudo enviar ${command} al agente: ${cause.message}`, { cause }))
        }
      )
    }).then((response) => {
      if (!response.ok) {
        if (
          response.error?.code === 'ACTIVE_SESSIONS' &&
          isNonNegativeSafeInteger(response.error.activeSessionCount) &&
          response.error.activeSessionCount > 0
        ) {
          throw new ActiveAgentSessionsError(response.error.activeSessionCount)
        }
        throw new Error(response.error?.message ?? `El agente rechazó ${command}.`)
      }
      return response
    })
  }

  private readProtocolOutput(child: ChildProcessWithoutNullStreams, chunk: string): void {
    if (child !== this.child) return
    this.outputBuffer += chunk
    if (this.outputBuffer.length > MAX_PROTOCOL_LINE_LENGTH && !this.outputBuffer.includes('\n')) {
      this.outputBuffer = ''
      this.reportProtocolError('El agente produjo una línea JSON Lines demasiado larga.')
      return
    }
    let newline = this.outputBuffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.outputBuffer.slice(0, newline).trim()
      this.outputBuffer = this.outputBuffer.slice(newline + 1)
      if (line) this.handleProtocolMessage(line)
      newline = this.outputBuffer.indexOf('\n')
    }
  }

  private handleProtocolMessage(line: string): void {
    let message: unknown
    try {
      message = JSON.parse(line) as unknown
    } catch {
      this.reportProtocolError('El agente emitió una línea que no es JSON válido.')
      return
    }
    const record = asRecord(message)
    if (record?.type === 'response' && typeof record.id === 'string') {
      const pending = this.pendingRequests.get(record.id)
      if (!pending || typeof record.ok !== 'boolean') return
      clearTimeout(pending.timeout)
      this.pendingRequests.delete(record.id)
      if (record.ok) {
        pending.resolve({ id: record.id, ok: true, result: record.result })
      } else {
        const error = asRecord(record.error)
        pending.resolve({
          id: record.id,
          ok: false,
          error: {
            message: typeof error?.message === 'string' ? error.message : 'Error del agente.',
            ...(typeof error?.code === 'string' ? { code: error.code } : {}),
            ...(isNonNegativeSafeInteger(error?.activeSessionCount)
              ? { activeSessionCount: error.activeSessionCount }
              : {})
          }
        })
      }
      return
    }
    if (record?.type !== 'event' || typeof record.event !== 'string') {
      this.reportProtocolError('El agente emitió un mensaje con un esquema desconocido.')
      return
    }
    if (!isAgentEventType(record.event)) {
      this.reportProtocolError(`El agente emitió un evento desconocido: ${record.event}.`)
      return
    }
    let event: AgentEvent = {
      type: record.event,
      ...(isAgentProcessStatus(record.status) ? { status: record.status } : {}),
      ...(typeof record.message === 'string' ? { message: record.message } : {}),
      ...(typeof record.timestamp === 'string' ? { timestamp: record.timestamp } : {}),
      ...(asRecord(record.data) ? { data: asRecord(record.data)! } : {})
    }
    if (event.type === 'backend-state') {
      const state = parseAgentBackendState(event.data)
      if (!state) {
        this.reportProtocolError('El agente emitió un estado del backend no válido.')
        return
      }
      this.backendState = state
      event = { ...event, backendState: state }
      if (state.authentication !== 'REGISTERED' && this.remoteAccessAllowed) {
        void this.setRemoteAccessAllowed(false).catch((cause: unknown) => {
          const detail = cause instanceof Error ? cause.message : String(cause)
          const message = `No se pudo revocar el acceso remoto tras perder la autenticación del agente: ${detail}`
          this.error = message
          this.record('error', message)
          this.publish({ type: 'error', message })
        })
      }
    } else if (event.type === 'lan-status') {
      const status = asRecord(event.data)?.status
      if (!isLanDiscoveryStatus(status)) {
        this.reportProtocolError('El agente emitió un estado de descubrimiento LAN no válido.')
        return
      }
      this.lanDiscoveryStatus = status
      event = { ...event, lanDiscoveryStatus: status }
    }
    if (event.type === 'status' && event.status) {
      this.status = event.status
      if (event.status === 'error') {
        this.error = event.message ?? this.error
      }
    }
    if (event.type === 'error' && event.message) this.error = event.message
    if (event.type === 'diagnostic' && event.message) {
      this.diagnostic = event.message
      this.rememberDiagnostic(event.message)
      this.record('info', event.message)
    }
    this.publish(event)
  }

  private readLogOutput(chunk: string): void {
    const lines = chunk.split(/\r?\n/)
    for (const line of lines) {
      if (!line.trim()) continue
      this.diagnostic = line
      this.rememberDiagnostic(line)
      this.record('info', line)
      this.publish({
        type: 'diagnostic',
        message: line,
        data: { source: 'stderr' }
      })
    }
  }

  private rememberDiagnostic(message: string): void {
    const detail =
      message.length > MAX_DIAGNOSTIC_LENGTH
        ? `${message.slice(0, MAX_DIAGNOSTIC_LENGTH)}… (detalle truncado)`
        : message
    this.diagnostics = [...this.diagnostics.slice(-(MAX_RECENT_DIAGNOSTICS - 1)), detail]
  }

  private reportProtocolError(message: string): void {
    this.error = message
    this.record('error', message)
    this.publish({ type: 'error', message })
  }

  private handleExit(
    child: ChildProcessWithoutNullStreams,
    code: number | null,
    signal: NodeJS.Signals | null
  ): void {
    if (this.child !== child) return
    this.child = null
    this.rejectPendingRequests(new Error('El agente terminó antes de responder.'))
    this.backendState = {
      ...this.backendState,
      connection: 'OFFLINE'
    }
    this.remoteAccessAllowed = false
    this.lanDiscoveryStatus = 'OFFLINE'
    const wasStopping = this.stopping
    this.stopping = false
    if (wasStopping) {
      this.status = 'stopped'
      this.publish({ type: 'status', status: this.status })
      return
    }

    const detail = `JRemote Agent terminó inesperadamente (código ${code ?? 'desconocido'}, señal ${signal ?? 'ninguna'}).`
    this.error = detail
    this.record('error', detail)
    this.publish({ type: 'error', status: 'error', message: detail })
    if (this.restartAttempts >= MAX_RESTART_ATTEMPTS) {
      this.status = 'error'
      this.publish({ type: 'status', status: this.status, message: detail })
      return
    }
    const delay = 1000 * 2 ** this.restartAttempts
    this.restartAttempts += 1
    this.status = 'starting'
    this.publish({
      type: 'diagnostic',
      message: `Se reintentará iniciar el agente en ${delay / 1000} s (${this.restartAttempts}/${MAX_RESTART_ATTEMPTS}).`
    })
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void this.start().catch((cause: unknown) => {
        this.record('error', cause instanceof Error ? cause.message : String(cause))
      })
    }, delay)
  }

  private rejectPendingRequests(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timeout)
      pending.reject(error)
    }
    this.pendingRequests.clear()
  }

  private publish(event: AgentEvent): void {
    const enriched = { ...event, timestamp: event.timestamp ?? new Date().toISOString() }
    this.onEvent(enriched)
  }

  private record(level: 'info' | 'warn' | 'error', message: string): void {
    const line = `[${new Date().toISOString()}] [${level}] ${message.replace(/\s+/g, ' ')}`
    if (level === 'error') console.error(`[JRemote Agent] ${message}`)
    else if (level === 'warn') console.warn(`[JRemote Agent] ${message}`)
    else console.info(`[JRemote Agent] ${message}`)
    void mkdir(this.userDataPath, { recursive: true, mode: 0o700 })
      .then(() =>
        appendFile(join(this.userDataPath, 'jremote-agent.log'), `${line}\n`, { mode: 0o600 })
      )
      .catch((cause: unknown) => {
        console.error('[JRemote Desktop] No se pudo guardar el log del agente.', cause)
      })
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function validateWallpaperDeviceId(deviceId: string): void {
  if (!/^(?:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|[\da-f]{64})$/i.test(deviceId)) {
    throw new Error('El identificador del equipo no es válido para el fondo.')
  }
}

function parseWallpaperResult(value: unknown): string | null {
  const result = asRecord(value)
  const jpegBase64 = result?.jpegBase64
  if (jpegBase64 === null) return null
  if (
    typeof jpegBase64 !== 'string' ||
    jpegBase64.length === 0 ||
    jpegBase64.length > MAX_WALLPAPER_BASE64_LENGTH ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(jpegBase64)
  ) {
    throw new Error('El agente respondió con un fondo de pantalla no válido.')
  }
  return jpegBase64
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && typeof value === 'number' && value >= 0
}

function isAgentSystemInfo(value: unknown): value is AgentSystemInfo {
  const record = asRecord(value)
  return (
    record !== null &&
    (record.hostname === null || typeof record.hostname === 'string') &&
    typeof record.operatingSystem === 'string' &&
    (record.osVersion === null || typeof record.osVersion === 'string') &&
    (record.deviceId === null || typeof record.deviceId === 'string')
  )
}

function isAgentEventType(value: string): value is AgentEvent['type'] {
  return [
    'status',
    'version',
    'device',
    'lan-device',
    'lan-host',
    'connection',
    'capture',
    'diagnostic',
    'error',
    'backend-state',
    'lan-status',
    'lan-session-request',
    'lan-session-expired',
    'lan-session-ended',
    'lan-control-request'
  ].includes(value)
}

function parseAgentBackendState(value: unknown): AgentBackendState | null {
  const record = asRecord(value)
  if (
    !record ||
    !isBackendConnectionStatus(record.connection) ||
    !isAgentAuthenticationStatus(record.authentication) ||
    !isDeviceRegistrationStatus(record.deviceRegistration)
  ) {
    return null
  }
  return {
    connection: record.connection,
    authentication: record.authentication,
    deviceRegistration: record.deviceRegistration
  }
}

function isBackendConnectionStatus(value: unknown): value is BackendConnectionStatus {
  return (
    value === 'ONLINE' || value === 'CONNECTING' || value === 'OFFLINE' || value === 'SERVER_ERROR'
  )
}

function isAgentAuthenticationStatus(value: unknown): value is AgentAuthenticationStatus {
  return (
    value === 'CHECKING' ||
    value === 'REGISTERED' ||
    value === 'ENROLLMENT_REQUIRED' ||
    value === 'AUTHENTICATION_REQUIRED'
  )
}

function isDeviceRegistrationStatus(value: unknown): value is DeviceRegistrationStatus {
  return value === 'UNKNOWN' || value === 'REGISTERED' || value === 'NOT_REGISTERED'
}

function isLanDiscoveryStatus(value: unknown): value is LanDiscoveryStatus {
  return value === 'CONNECTING' || value === 'ONLINE' || value === 'OFFLINE'
}

function isAgentProcessStatus(value: unknown): value is AgentProcessStatus {
  return (
    value === 'starting' ||
    value === 'running' ||
    value === 'stopping' ||
    value === 'stopped' ||
    value === 'error' ||
    value === 'unavailable' ||
    value === 'incompatible'
  )
}
