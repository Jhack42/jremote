import type { SignalingMessage, SignalingTransport } from './session'
import type { LanSignedMessage, LanSigningIdentity } from '../../types'

interface LanSignalingOptions {
  hostFingerprint: string
  hostPublicKey: string
  peerName: string
  getIdentity: () => Promise<LanSigningIdentity>
  signMessage: (message: string) => Promise<LanSignedMessage>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSignalingMessage(value: unknown): value is SignalingMessage {
  if (!isRecord(value) || typeof value.sessionId !== 'string') return false
  if (value.type === 'ice-candidate') {
    if (value.candidate === null) return true
    if (!isRecord(value.candidate)) return false
    return (
      (value.candidate.candidate === undefined || typeof value.candidate.candidate === 'string') &&
      (value.candidate.sdpMid === undefined ||
        typeof value.candidate.sdpMid === 'string' ||
        value.candidate.sdpMid === null) &&
      (value.candidate.sdpMLineIndex === undefined ||
        typeof value.candidate.sdpMLineIndex === 'number' ||
        value.candidate.sdpMLineIndex === null) &&
      (value.candidate.usernameFragment === undefined ||
        typeof value.candidate.usernameFragment === 'string' ||
        value.candidate.usernameFragment === null)
    )
  }
  if (value.type === 'offer' || value.type === 'answer') {
    if (!isRecord(value.description)) return false
    return (
      value.description.type === value.type &&
      (value.description.sdp === undefined || typeof value.description.sdp === 'string')
    )
  }
  if (value.type === 'ready' || value.type === 'close') {
    return (
      (value.reason === undefined || typeof value.reason === 'string') &&
      (value.message === undefined || typeof value.message === 'string')
    )
  }
  if (value.type === 'error') {
    return (
      typeof value.message === 'string' &&
      (value.status === undefined || typeof value.status === 'number')
    )
  }
  if (value.type === 'peer-state') {
    return (
      (value.state === 'connected' || value.state === 'failed') &&
      (value.message === undefined || typeof value.message === 'string')
    )
  }
  return false
}

export class WebSocketSignalingTransport implements SignalingTransport {
  private readonly socket: WebSocket
  private readonly listeners = new Set<(message: SignalingMessage) => void>()
  private readonly onError: (error: Error) => void
  private readonly lan: LanSignalingOptions | undefined
  private closeRequested = false
  private receivedError = false
  private lanAuthenticated = false
  private lanHandshakeState: 'idle' | 'challenge' | 'approval' = 'idle'
  private lanHandshakePromise: Promise<void> | null = null
  private resolveLanHandshake: (() => void) | null = null
  private rejectLanHandshake: ((error: Error) => void) | null = null
  private lanHandshakeTimeout: number | null = null

  constructor(
    url: string,
    private readonly sessionId: string,
    onError: (error: Error) => void,
    lan?: LanSignalingOptions
  ) {
    const parsedUrl = new URL(url)
    if (parsedUrl.protocol !== 'ws:' && parsedUrl.protocol !== 'wss:') {
      throw new Error('La señalización debe usar WebSocket seguro (WSS) o ws en desarrollo local.')
    }
    this.socket = new WebSocket(parsedUrl)
    this.onError = onError
    this.lan = lan
    this.socket.addEventListener('message', (event: MessageEvent<unknown>) => {
      void this.handleSocketMessage(event.data).catch((cause: unknown) => {
        this.fail(cause instanceof Error ? cause : new Error('Falló la señalización LAN.'))
      })
    })
    this.socket.addEventListener('error', () => {
      this.onError(
        new Error(`Falló la conexión WebSocket de señalización con ${parsedUrl.origin}.`)
      )
    })
    this.socket.addEventListener('close', (event) => {
      if (!this.closeRequested && !this.receivedError) {
        this.onError(
          new Error(
            `El servidor cerró la señalización (código ${event.code}${event.reason ? `: ${event.reason}` : ''}).`
          )
        )
      }
    })
  }

  connect(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) {
      return this.lan ? this.authenticateLanPeer() : Promise.resolve()
    }
    if (this.socket.readyState !== WebSocket.CONNECTING) {
      return Promise.reject(new Error('La conexión de señalización ya está cerrada.'))
    }
    return new Promise<void>((resolve, reject) => {
      const handleOpen = (): void => {
        cleanUp()
        resolve()
      }
      const handleClose = (): void => {
        cleanUp()
        reject(new Error('El servidor cerró la señalización antes de conectar.'))
      }
      const handleError = (): void => {
        cleanUp()
        reject(new Error('No se pudo establecer la conexión de señalización.'))
      }
      const cleanUp = (): void => {
        this.socket.removeEventListener('open', handleOpen)
        this.socket.removeEventListener('close', handleClose)
        this.socket.removeEventListener('error', handleError)
      }
      this.socket.addEventListener('open', handleOpen, { once: true })
      this.socket.addEventListener('close', handleClose, { once: true })
      this.socket.addEventListener('error', handleError, { once: true })
    }).then(() => (this.lan ? this.authenticateLanPeer() : undefined))
  }

  async send(message: SignalingMessage): Promise<void> {
    if (this.socket.readyState !== WebSocket.OPEN) {
      throw new Error('El canal WebSocket de señalización no está conectado.')
    }
    const payload = JSON.stringify(message)
    if (!this.lan) {
      this.socket.send(payload)
      return
    }
    if (!this.lanAuthenticated) {
      throw new Error('La identidad del equipo anfitrión todavía no fue verificada.')
    }
    const signed = await this.lan.signMessage(payload)
    this.socket.send(
      JSON.stringify({
        type: 'signed-signal',
        payload,
        signature: signed.signature
      })
    )
  }

  subscribe(listener: (message: SignalingMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  close(): void {
    this.closeRequested = true
    this.listeners.clear()
    if (this.lanHandshakeTimeout !== null) {
      window.clearTimeout(this.lanHandshakeTimeout)
      this.lanHandshakeTimeout = null
    }
    this.rejectLanHandshake?.(new Error('La sesión LAN se cerró antes de ser aprobada.'))
    if (
      this.socket.readyState === WebSocket.OPEN ||
      this.socket.readyState === WebSocket.CONNECTING
    ) {
      this.socket.close(1000, 'Sesión finalizada')
    }
  }

  private authenticateLanPeer(): Promise<void> {
    const lan = this.lan
    if (!lan) return Promise.resolve()
    if (this.lanHandshakePromise) return this.lanHandshakePromise
    this.lanHandshakeState = 'challenge'
    this.lanHandshakePromise = new Promise<void>((resolve, reject) => {
      this.resolveLanHandshake = resolve
      this.rejectLanHandshake = reject
      this.lanHandshakeTimeout = window.setTimeout(() => {
        this.fail(new Error('No se aprobó la conexión LAN dentro del tiempo permitido.'))
      }, 65_000)
      this.socket.send(
        JSON.stringify({
          type: 'session-hello',
          sessionId: this.sessionId,
          peerName: sanitizePeerName(lan.peerName)
        })
      )
    })
    return this.lanHandshakePromise
  }

  private async handleSocketMessage(data: unknown): Promise<void> {
    if (typeof data !== 'string') {
      throw new Error('El servidor de señalización envió un mensaje no textual.')
    }
    let payload: unknown
    try {
      payload = JSON.parse(data) as unknown
    } catch {
      throw new Error('El servidor de señalización envió JSON no válido.')
    }
    if (this.lan && !this.lanAuthenticated) {
      await this.handleLanHandshakeMessage(payload)
      return
    }
    if (this.lan) {
      if (!isRecord(payload) || payload.type !== 'signed-signal') {
        throw new Error('La señalización LAN recibida no tiene firma.')
      }
      if (
        typeof payload.payload !== 'string' ||
        typeof payload.signature !== 'string' ||
        !(await verifyEd25519Signature(this.lan.hostPublicKey, payload.payload, payload.signature))
      ) {
        throw new Error('No se pudo verificar la firma de la señalización LAN.')
      }
      try {
        payload = JSON.parse(payload.payload) as unknown
      } catch {
        throw new Error('La señalización LAN firmada no contiene JSON válido.')
      }
    }
    if (isRecord(payload) && payload.type === 'error' && !('sessionId' in payload)) {
      payload = { ...payload, sessionId: this.sessionId }
    }
    if (!isSignalingMessage(payload)) {
      throw new Error('El servidor de señalización envió un mensaje con formato no válido.')
    }
    if (payload.type === 'error') this.receivedError = true
    this.listeners.forEach((listener) => listener(payload))
  }

  private async handleLanHandshakeMessage(payload: unknown): Promise<void> {
    const lan = this.lan
    if (!lan || !isRecord(payload)) {
      throw new Error('El anfitrión envió una respuesta de identidad no válida.')
    }
    if (payload.type === 'error') {
      const message =
        typeof payload.message === 'string' ? payload.message : 'El anfitrión rechazó la conexión.'
      this.receivedError = true
      throw new Error(message)
    }
    if (this.lanHandshakeState === 'challenge') {
      if (
        payload.type !== 'challenge' ||
        payload.sessionId !== this.sessionId ||
        typeof payload.nonce !== 'string' ||
        payload.fingerprint !== lan.hostFingerprint ||
        payload.publicKey !== lan.hostPublicKey ||
        typeof payload.signature !== 'string'
      ) {
        throw new Error('La identidad del anfitrión no coincide con el equipo detectado.')
      }
      const challenge = `jremote-challenge-v1|${this.sessionId}|${payload.nonce}`
      if (
        !(await verifyEd25519Signature(lan.hostPublicKey, challenge, payload.signature)) ||
        (await fingerprintOfPublicKey(lan.hostPublicKey)) !== lan.hostFingerprint.toLowerCase()
      ) {
        throw new Error('No se pudo verificar criptográficamente la identidad del anfitrión.')
      }
      const peerName = sanitizePeerName(lan.peerName)
      const proof = JSON.stringify({
        type: 'session-auth-proof',
        sessionId: this.sessionId,
        nonce: payload.nonce,
        peerName
      })
      const identity = await lan.getIdentity()
      const signed = await lan.signMessage(proof)
      if (signed.fingerprint !== identity.fingerprint || signed.publicKey !== identity.publicKey) {
        throw new Error('La identidad LAN local cambió durante el inicio de la sesión.')
      }
      this.lanHandshakeState = 'approval'
      this.socket.send(
        JSON.stringify({
          type: 'session-auth',
          sessionId: this.sessionId,
          peerName,
          fingerprint: identity.fingerprint,
          publicKey: identity.publicKey,
          proof,
          signature: signed.signature
        })
      )
      return
    }
    if (this.lanHandshakeState !== 'approval' || payload.type !== 'signed-signal') {
      throw new Error('El anfitrión envió una respuesta de aprobación inesperada.')
    }
    if (
      typeof payload.payload !== 'string' ||
      typeof payload.signature !== 'string' ||
      !(await verifyEd25519Signature(lan.hostPublicKey, payload.payload, payload.signature))
    ) {
      throw new Error('No se pudo verificar la aprobación firmada del anfitrión.')
    }
    let signal: unknown
    try {
      signal = JSON.parse(payload.payload) as unknown
    } catch {
      throw new Error('La aprobación firmada del anfitrión no contiene JSON válido.')
    }
    if (
      !isSignalingMessage(signal) ||
      signal.type !== 'ready' ||
      signal.sessionId !== this.sessionId
    ) {
      throw new Error('El anfitrión devolvió un mensaje de aprobación no válido.')
    }
    this.lanAuthenticated = true
    if (this.lanHandshakeTimeout !== null) {
      window.clearTimeout(this.lanHandshakeTimeout)
      this.lanHandshakeTimeout = null
    }
    this.listeners.forEach((listener) => listener(signal))
    this.resolveLanHandshake?.()
    this.resolveLanHandshake = null
    this.rejectLanHandshake = null
  }

  private fail(error: Error): void {
    if (!this.closeRequested) this.onError(error)
    if (!this.lanAuthenticated && this.rejectLanHandshake) {
      if (this.lanHandshakeTimeout !== null) {
        window.clearTimeout(this.lanHandshakeTimeout)
        this.lanHandshakeTimeout = null
      }
      this.rejectLanHandshake(error)
      this.rejectLanHandshake = null
      this.resolveLanHandshake = null
    }
  }
}

function sanitizePeerName(name: string): string {
  const cleaned = Array.from(name)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return codePoint > 0x1f && codePoint !== 0x7f
    })
    .slice(0, 80)
    .join('')
  return cleaned || 'Equipo JRemote'
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[\da-z_-]+$/i.test(value)) throw new Error('La identidad LAN contiene base64 no válido.')
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

async function verifyEd25519Signature(
  publicKey: string,
  message: string,
  signature: string
): Promise<boolean> {
  const keyBytes = decodeBase64Url(publicKey)
  const signatureBytes = decodeBase64Url(signature)
  if (keyBytes.byteLength !== 32 || signatureBytes.byteLength !== 64) return false
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'Ed25519' },
    false,
    ['verify']
  )
  return crypto.subtle.verify(
    { name: 'Ed25519' },
    key,
    toArrayBuffer(signatureBytes),
    toArrayBuffer(new TextEncoder().encode(message))
  )
}

async function fingerprintOfPublicKey(publicKey: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(decodeBase64Url(publicKey)))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}
