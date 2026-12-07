import type { SignalingMessage, SignalingTransport } from './session'
import { isRecord } from '../api-client'

function isSignalingMessage(value: unknown): value is SignalingMessage {
  if (!isRecord(value)) return false
  const message = value
  if (typeof message.sessionId !== 'string') return false
  if (message.type === 'ice-candidate') {
    if (message.candidate === null) return true
    if (!isRecord(message.candidate)) return false
    return (message.candidate.candidate === undefined || typeof message.candidate.candidate === 'string') &&
      (message.candidate.sdpMid === undefined || typeof message.candidate.sdpMid === 'string' || message.candidate.sdpMid === null) &&
      (message.candidate.sdpMLineIndex === undefined || typeof message.candidate.sdpMLineIndex === 'number' || message.candidate.sdpMLineIndex === null) &&
      (message.candidate.usernameFragment === undefined || typeof message.candidate.usernameFragment === 'string' || message.candidate.usernameFragment === null)
  }
  if (message.type === 'offer' || message.type === 'answer') {
    if (!isRecord(message.description)) return false
    return message.description.type === message.type &&
      (message.description.sdp === undefined || typeof message.description.sdp === 'string')
  }
  if (message.type === 'ready' || message.type === 'close') {
    return (message.reason === undefined || typeof message.reason === 'string') &&
      (message.message === undefined || typeof message.message === 'string')
  }
  if (message.type === 'error') {
    return typeof message.message === 'string' &&
      (message.status === undefined || typeof message.status === 'number')
  }
  if (message.type === 'peer-state') {
    return (message.state === 'connected' || message.state === 'failed') &&
      (message.message === undefined || typeof message.message === 'string')
  }
  return false
}

export class WebSocketSignalingTransport implements SignalingTransport {
  private readonly socket: WebSocket
  private readonly listeners = new Set<(message: SignalingMessage) => void>()
  private readonly onError: (error: Error) => void
  private closeRequested = false
  private receivedError = false

  constructor(url: string, onError: (error: Error) => void) {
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
      if (!isSignalingMessage(payload)) {
        this.onError(new Error('El servidor de señalización envió un mensaje con formato no válido.'))
        return
      }
      if (payload.type === 'error') this.receivedError = true
      const logDetails = { sessionId: payload.sessionId, type: payload.type }
      if (payload.type === 'ice-candidate') {
        console.debug('[JRemote señalización] mensaje recibido', logDetails)
      } else {
        console.info('[JRemote señalización] mensaje recibido', {
          ...logDetails,
          ...(payload.type === 'error' ? { status: payload.status, message: payload.message } : {}),
          ...(payload.type === 'close' ? { reason: payload.reason, message: payload.message } : {}),
          ...(payload.type === 'peer-state' ? { state: payload.state, message: payload.message } : {})
        })
      }
      this.listeners.forEach((listener) => listener(payload))
    })
    this.socket.addEventListener('error', () => {
      console.error('[JRemote señalización] error de transporte WebSocket', { url: parsedUrl.origin })
      this.onError(new Error('Falló la conexión WebSocket de señalización.'))
    })
    this.socket.addEventListener('close', (event) => {
      console.warn('[JRemote señalización] WebSocket cerrado', {
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean
      })
      if (!this.closeRequested && !this.receivedError) {
        this.onError(new Error(
          `El servidor cerró la señalización (código ${event.code}${event.reason ? `: ${event.reason}` : ''}).`
        ))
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
    if (message.type === 'ice-candidate') {
      console.debug('[JRemote señalización] enviando mensaje', {
        sessionId: message.sessionId,
        type: message.type
      })
    } else {
      console.info('[JRemote señalización] enviando mensaje', {
        sessionId: message.sessionId,
        type: message.type,
        ...(message.type === 'peer-state' ? { state: message.state } : {})
      })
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
    if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) {
      console.info('[JRemote señalización] cierre solicitado por el cliente')
      this.socket.close(1000, 'Sesión finalizada')
    }
  }
}
