import type { SignalingMessage, SignalingTransport } from './session'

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
  private closeRequested = false
  private receivedError = false

  constructor(
    url: string,
    private readonly sessionId: string,
    onError: (error: Error) => void
  ) {
    const parsedUrl = new URL(url)
    if (parsedUrl.protocol !== 'ws:' && parsedUrl.protocol !== 'wss:') {
      throw new Error('La señalización debe usar WebSocket seguro (WSS) o ws en desarrollo local.')
    }
    this.socket = new WebSocket(parsedUrl)
    this.onError = onError
    this.socket.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (typeof event.data !== 'string') {
        this.onError(new Error('El servidor de señalización envió un mensaje no textual.'))
        return
      }
      let payload: unknown
      try {
        payload = JSON.parse(event.data) as unknown
      } catch {
        this.onError(new Error('El servidor de señalización envió JSON no válido.'))
        return
      }
      if (isRecord(payload) && payload.type === 'error' && !('sessionId' in payload)) {
        payload = { ...payload, sessionId: this.sessionId }
      }
      if (!isSignalingMessage(payload)) {
        this.onError(
          new Error('El servidor de señalización envió un mensaje con formato no válido.')
        )
        return
      }
      if (payload.type === 'error') this.receivedError = true
      this.listeners.forEach((listener) => listener(payload))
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
    if (this.socket.readyState === WebSocket.OPEN) return Promise.resolve()
    if (this.socket.readyState !== WebSocket.CONNECTING) {
      return Promise.reject(new Error('La conexión de señalización ya está cerrada.'))
    }
    return new Promise((resolve, reject) => {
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
    })
  }

  async send(message: SignalingMessage): Promise<void> {
    if (this.socket.readyState !== WebSocket.OPEN) {
      throw new Error('El canal WebSocket de señalización no está conectado.')
    }
    this.socket.send(JSON.stringify(message))
  }

  subscribe(listener: (message: SignalingMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  close(): void {
    this.closeRequested = true
    this.listeners.clear()
    if (
      this.socket.readyState === WebSocket.OPEN ||
      this.socket.readyState === WebSocket.CONNECTING
    ) {
      this.socket.close(1000, 'Sesión finalizada')
    }
  }
}
