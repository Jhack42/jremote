import { useCallback, useEffect, useRef, useState } from 'react'
import { WebRtcSession } from './webrtc/session'
import { WebSocketSignalingTransport } from './webrtc/websocket-signaling'
import { connectionsService } from './backendApi'
import { notifyWallpaperUpdated } from './wallpaperEvents'
import type { RemoteSession } from '../types'

const screenChannelLabel = 'jremote-screen-v1'
const pointerChannelLabel = 'jremote-pointer-v1'
const wallpaperChannelLabel = 'jremote-wallpaper-v1'
const maxWallpaperBytes = 192 * 1024
type ConnectionState = 'connecting' | 'connected' | 'failed' | 'closed'
type RemoteInputStatus = 'disabled' | 'requesting' | 'ready' | 'denied' | 'error'
export type VideoResolution = 360 | 480 | 720 | 900 | 1080
export type VideoFps = 15 | 24 | 30 | 45 | 60
export type RemoteCursorMode = 'smooth' | 'native'

interface VideoSettings {
  height: VideoResolution
  fps: VideoFps
}

interface StreamMetrics {
  captureFps: number | null
  targetFps: number | null
  encodedFps: number | null
  rtpSentFps: number | null
  receivedFps: number
  decodedFps: number
  renderedFps: number
  bitrateKbps: number
  lostPacketsPerSecond: number
  retransmittedPacketsPerSecond: number
  rttMs: number | null
  audioJitterBufferMs: number | null
  videoJitterMs: number | null
  videoJitterBufferMs: number | null
  encoderQueueMs: number | null
  scaleMs: number | null
  conversionMs: number | null
  encodeMs: number | null
  encoderPipelineMs: number | null
  rtpWriteMs: number | null
  captureWaitMs: number | null
  encoderSubmitMs: number | null
  targetBitrateKbps: number | null
  decodeMs: number | null
  cpuUsagePercent: number | null
  gpuUsagePercent: number | null
  candidateType: string
  codec: string
  encoder: string
  bitrateControl: string
  decoder: string
}

export type AgentProgressStatus = 'started' | 'active' | 'completed' | 'warning' | 'error' | 'info'

export interface AgentProgressEvent {
  sequence: number
  stage: string
  status: AgentProgressStatus
  message: string
  elapsedMs: number
  details: Record<string, unknown>
  receivedAtMs: number
}

export interface CaptureDiagnostics {
  streamState: string | null
  nodeId: number | null
  framesReceived: number
  framesPerSecond: number
  lastFrameAgeMs: number | null
  bufferErrors: number
  emptyDequeues: number
  lastError: string | null
  successfulRecoveries: number
  lastRecoveryMs: number | null
  portalSessionClosed: boolean | null
  portalPersistenceStatus: string | null
  screenLocked: boolean | null
  displayPowerSaveMode: number | null
  systemSuspended: boolean | null
  loginSessionActive: boolean | null
  cursorVisible: boolean | null
  cursorError: string | null
}

export interface RemotePointerDiagnostics {
  channelState: RTCDataChannelState
  status: 'waiting' | 'sent' | 'position' | 'applied' | 'denied' | 'disabled' | 'error'
  sequence: number | null
  requestedX: number | null
  requestedY: number | null
  appliedX: number | null
  appliedY: number | null
  screenWidth: number | null
  screenHeight: number | null
  confirmationMs: number | null
  applyMs: number | null
  inputMethod: string | null
  error: string | null
}

interface RemoteFrameStatus {
  hasReceived: boolean
  isLive: boolean
  lastFrameAgeMs: number | null
}

const defaultVideoSettings: VideoSettings = { height: 1080, fps: 30 }
const videoSettingsStorageKey = 'jremote.video-settings.v1'
const maxAgentProgressEvents = 40

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function booleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function parseAgentProgressEvent(value: unknown): Omit<AgentProgressEvent, 'receivedAtMs'> | null {
  if (!isRecord(value)) return null
  const status = value.status
  if (
    value.type !== 'agent-progress' ||
    value.version !== 1 ||
    typeof value.sequence !== 'number' ||
    !Number.isInteger(value.sequence) ||
    typeof value.stage !== 'string' ||
    typeof value.message !== 'string' ||
    typeof value.elapsedMs !== 'number' ||
    !Number.isFinite(value.elapsedMs) ||
    (status !== 'started' &&
      status !== 'active' &&
      status !== 'completed' &&
      status !== 'warning' &&
      status !== 'error' &&
      status !== 'info')
  ) {
    return null
  }
  return {
    sequence: value.sequence,
    stage: value.stage,
    status,
    message: value.message,
    elapsedMs: value.elapsedMs,
    details: isRecord(value.details) ? value.details : {}
  }
}

function parseCaptureDiagnostics(value: unknown): CaptureDiagnostics | null {
  if (!isRecord(value)) return null
  return {
    streamState: stringOrNull(value.streamState),
    nodeId: numberOrNull(value.nodeId),
    framesReceived: numberOrNull(value.framesReceived) ?? 0,
    framesPerSecond: numberOrNull(value.framesPerSecond) ?? 0,
    lastFrameAgeMs: numberOrNull(value.lastFrameAgeMs),
    bufferErrors: numberOrNull(value.bufferErrors) ?? 0,
    emptyDequeues: numberOrNull(value.emptyDequeues) ?? 0,
    lastError: stringOrNull(value.lastError),
    successfulRecoveries: numberOrNull(value.successfulRecoveries) ?? 0,
    lastRecoveryMs: numberOrNull(value.lastRecoveryMs),
    portalSessionClosed: booleanOrNull(value.portalSessionClosed),
    portalPersistenceStatus: stringOrNull(value.portalPersistenceStatus),
    screenLocked: booleanOrNull(value.screenLocked),
    displayPowerSaveMode: numberOrNull(value.displayPowerSaveMode),
    systemSuspended: booleanOrNull(value.systemSuspended),
    loginSessionActive: booleanOrNull(value.loginSessionActive),
    cursorVisible: booleanOrNull(value.cursorVisible),
    cursorError: stringOrNull(value.cursorError)
  }
}

function initialStreamMetrics(): StreamMetrics {
  return {
    captureFps: null,
    targetFps: null,
    encodedFps: null,
    rtpSentFps: null,
    receivedFps: 0,
    decodedFps: 0,
    renderedFps: 0,
    bitrateKbps: 0,
    lostPacketsPerSecond: 0,
    retransmittedPacketsPerSecond: 0,
    rttMs: null,
    audioJitterBufferMs: null,
    videoJitterMs: null,
    videoJitterBufferMs: null,
    encoderQueueMs: null,
    scaleMs: null,
    conversionMs: null,
    encodeMs: null,
    encoderPipelineMs: null,
    rtpWriteMs: null,
    captureWaitMs: null,
    encoderSubmitMs: null,
    targetBitrateKbps: null,
    decodeMs: null,
    cpuUsagePercent: null,
    gpuUsagePercent: null,
    candidateType: '—',
    codec: '—',
    encoder: '—',
    bitrateControl: '—',
    decoder: '—'
  }
}

function readVideoSettings(): VideoSettings {
  try {
    const saved = window.localStorage.getItem(videoSettingsStorageKey)
    if (!saved) return defaultVideoSettings
    const parsed: unknown = JSON.parse(saved)
    if (typeof parsed !== 'object' || parsed === null) return defaultVideoSettings
    const { height, fps } = parsed as Record<string, unknown>
    if (
      (height === 360 || height === 480 || height === 720 || height === 900 || height === 1080) &&
      (fps === 15 || fps === 24 || fps === 30 || fps === 45 || fps === 60)
    ) {
      return { height, fps }
    }
    console.warn(
      '[JRemote Desktop] Configuración de vídeo guardada no compatible; se usarán los valores predeterminados.'
    )
  } catch (error) {
    console.warn('[JRemote Desktop] No se pudo cargar la configuración de vídeo.', error)
  }
  return defaultVideoSettings
}

interface FrameAssembly {
  id: number
  chunks: (ArrayBuffer | null)[]
  received: number
  bytes: number
}

function keyboardHidUsage(code: string): number | null {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return 0x04 + letter[1].charCodeAt(0) - 65

  const digit = /^Digit([0-9])$/.exec(code)
  if (digit) return digit[1] === '0' ? 0x27 : 0x1d + Number(digit[1])

  const usages: Record<string, number> = {
    Escape: 0x29,
    Backspace: 0x2a,
    Tab: 0x2b,
    Enter: 0x28,
    Space: 0x2c,
    Minus: 0x2d,
    Equal: 0x2e,
    BracketLeft: 0x2f,
    BracketRight: 0x30,
    Backslash: 0x31,
    Semicolon: 0x33,
    Quote: 0x34,
    Backquote: 0x35,
    Comma: 0x36,
    Period: 0x37,
    Slash: 0x38,
    CapsLock: 0x39,
    Insert: 0x49,
    Home: 0x4a,
    PageUp: 0x4b,
    Delete: 0x4c,
    End: 0x4d,
    PageDown: 0x4e,
    ArrowRight: 0x4f,
    ArrowLeft: 0x50,
    ArrowDown: 0x51,
    ArrowUp: 0x52,
    NumpadEnter: 0x58,
    ControlLeft: 0xe0,
    ShiftLeft: 0xe1,
    AltLeft: 0xe2,
    MetaLeft: 0xe3,
    ControlRight: 0xe4,
    ShiftRight: 0xe5,
    AltRight: 0xe6,
    MetaRight: 0xe7
  }
  return usages[code] ?? null
}

export function getRemotePointerPosition(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
  frameDimensions?: { width: number; height: number }
): { x: number; y: number } | null {
  const sourceWidth = video.videoWidth || frameDimensions?.width || 0
  const sourceHeight = video.videoHeight || frameDimensions?.height || 0
  if (!sourceWidth || !sourceHeight) return null
  const bounds = video.getBoundingClientRect()
  const scale =
    getComputedStyle(video).objectFit === 'none'
      ? 1
      : Math.min(bounds.width / sourceWidth, bounds.height / sourceHeight)
  const width = sourceWidth * scale
  const height = sourceHeight * scale
  const left = bounds.left + (bounds.width - width) / 2
  const top = bounds.top + (bounds.height - height) / 2
  if (clientX < left || clientX > left + width || clientY < top || clientY > top + height) {
    return null
  }
  return {
    x: (clientX - left) / width,
    y: (clientY - top) / height
  }
}

export function useRemoteConnection(
  session: RemoteSession,
  onError: (message: string) => void
): {
  stream: MediaStream | null
  frameUrl: string | null
  state: ConnectionState
  signalingState: 'connecting' | 'connected' | 'failed'
  agentPaired: boolean
  peerState: RTCPeerConnectionState
  screenChannelState: RTCDataChannelState
  videoSettings: VideoSettings
  setVideoSettings: (height: VideoResolution, fps: VideoFps) => void
  isVideoReconfiguring: boolean
  markVideoFramePresented: () => void
  metrics: StreamMetrics
  frameStatus: RemoteFrameStatus
  agentProgressEvents: AgentProgressEvent[]
  captureDiagnostics: CaptureDiagnostics | null
  pointerDiagnostics: RemotePointerDiagnostics
  captureStatus: 'unknown' | 'ready' | 'recovering' | 'unavailable'
  captureStatusMessage: string | null
  retry: () => void
  inputStatus: RemoteInputStatus
  canControl: boolean
  toggleControl: (cursorMode?: RemoteCursorMode) => void
  sendPointerMove: (x: number, y: number) => void
  sendPointerButton: (button: number, pressed: boolean) => boolean
  sendPointerScroll: (dx: number, dy: number, finish: boolean) => void
  sendKey: (code: string, pressed: boolean) => boolean
} {
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [frameUrl, setFrameUrl] = useState<string | null>(null)
  const [state, setState] = useState<ConnectionState>('connecting')
  const [signalingState, setSignalingState] = useState<'connecting' | 'connected' | 'failed'>(
    'connecting'
  )
  const [agentPaired, setAgentPaired] = useState(false)
  const [peerState, setPeerState] = useState<RTCPeerConnectionState>('new')
  const [screenChannelState, setScreenChannelState] = useState<RTCDataChannelState>('connecting')
  const [videoSettings, setVideoSettingsState] = useState<VideoSettings>(readVideoSettings)
  const [isVideoReconfiguring, setIsVideoReconfiguring] = useState(false)
  const [metrics, setMetrics] = useState<StreamMetrics>(initialStreamMetrics)
  const [frameStatus, setFrameStatus] = useState<RemoteFrameStatus>({
    hasReceived: false,
    isLive: false,
    lastFrameAgeMs: null
  })
  const [agentProgressEvents, setAgentProgressEvents] = useState<AgentProgressEvent[]>([])
  const [captureDiagnostics, setCaptureDiagnostics] = useState<CaptureDiagnostics | null>(null)
  const [pointerDiagnostics, setPointerDiagnostics] = useState<RemotePointerDiagnostics>({
    channelState: 'connecting',
    status: 'waiting',
    sequence: null,
    requestedX: null,
    requestedY: null,
    appliedX: null,
    appliedY: null,
    screenWidth: null,
    screenHeight: null,
    confirmationMs: null,
    applyMs: null,
    inputMethod: null,
    error: null
  })
  const [captureStatus, setCaptureStatus] = useState<
    'unknown' | 'ready' | 'recovering' | 'unavailable'
  >('unknown')
  const [captureStatusMessage, setCaptureStatusMessage] = useState<string | null>(null)
  const [inputStatus, setInputStatus] = useState<RemoteInputStatus>('disabled')
  const [retryVersion, setRetryVersion] = useState(0)
  const screenChannel = useRef<RTCDataChannel | null>(null)
  const pointerChannel = useRef<RTCDataChannel | null>(null)
  const peerRef = useRef<WebRtcSession | null>(null)
  const sendSequence = useRef(0)
  const pointerSequence = useRef(0)
  const pointerDiagnosticUpdatedAtRef = useRef(0)
  const pendingPointer = useRef<{ x: number; y: number } | null>(null)
  const pointerFrame = useRef<number | null>(null)
  const remoteStreamRef = useRef<MediaStream | null>(null)
  const keyboardProtocol = useRef<'legacy' | 'usb-hid-evdev'>('legacy')
  const currentFrameUrl = useRef<string | null>(null)
  const videoSettingsRef = useRef(videoSettings)
  const videoSettingsPendingRef = useRef(false)
  const videoReconfigurationTimeoutRef = useRef<number | null>(null)
  const lastVideoFrameAtRef = useRef<number | null>(null)
  const hasReceivedVideoFrameRef = useRef(false)
  const renderedFrameCountRef = useRef(0)

  const clearVideoReconfigurationTimeout = useCallback((): void => {
    if (videoReconfigurationTimeoutRef.current !== null) {
      window.clearTimeout(videoReconfigurationTimeoutRef.current)
      videoReconfigurationTimeoutRef.current = null
    }
  }, [])

  const setVideoSettings = useCallback(
    (height: VideoResolution, fps: VideoFps): void => {
      const next = { height, fps }
      videoSettingsRef.current = next
      setVideoSettingsState(next)
      try {
        window.localStorage.setItem(videoSettingsStorageKey, JSON.stringify(next))
      } catch (error) {
        console.warn('[JRemote Desktop] No se pudo guardar la configuración de vídeo.', error)
      }
      const channel = screenChannel.current
      if (channel?.readyState === 'open') {
        try {
          clearVideoReconfigurationTimeout()
          videoSettingsPendingRef.current = true
          setIsVideoReconfiguring(true)
          videoReconfigurationTimeoutRef.current = window.setTimeout(() => {
            if (!videoSettingsPendingRef.current) return
            videoSettingsPendingRef.current = false
            videoReconfigurationTimeoutRef.current = null
            setIsVideoReconfiguring(false)
            onError(
              `No llegaron frames nuevos tras solicitar el cambio a ${height}p · ${fps} FPS en 15 segundos.`
            )
          }, 15000)
          channel.send(JSON.stringify({ type: 'video-settings', ...next }))
        } catch (error) {
          clearVideoReconfigurationTimeout()
          videoSettingsPendingRef.current = false
          setIsVideoReconfiguring(false)
          onError(
            error instanceof Error ? error.message : 'No se pudo cambiar la calidad del vídeo.'
          )
        }
      }
    },
    [clearVideoReconfigurationTimeout, onError]
  )

  const markVideoFramePresented = useCallback((): void => {
    lastVideoFrameAtRef.current = Date.now()
    renderedFrameCountRef.current += 1
    if (!hasReceivedVideoFrameRef.current) {
      hasReceivedVideoFrameRef.current = true
    }
    setFrameStatus({
      hasReceived: true,
      isLive:
        peerRef.current?.connectionState === 'connected' &&
        Date.now() - lastVideoFrameAtRef.current <= 3000,
      lastFrameAgeMs: 0
    })
    if (videoSettingsPendingRef.current) {
      clearVideoReconfigurationTimeout()
      videoSettingsPendingRef.current = false
      setIsVideoReconfiguring(false)
    }
  }, [clearVideoReconfigurationTimeout])

  const retry = useCallback((): void => {
    setState('connecting')
    setSignalingState('connecting')
    setPeerState('new')
    setScreenChannelState('connecting')
    setAgentPaired(false)
    clearVideoReconfigurationTimeout()
    videoSettingsPendingRef.current = false
    setIsVideoReconfiguring(false)
    setMetrics(initialStreamMetrics())
    setFrameStatus({
      hasReceived: false,
      isLive: false,
      lastFrameAgeMs: null
    })
    setAgentProgressEvents([])
    setCaptureDiagnostics(null)
    setPointerDiagnostics({
      channelState: 'connecting',
      status: 'waiting',
      sequence: null,
      requestedX: null,
      requestedY: null,
      appliedX: null,
      appliedY: null,
      screenWidth: null,
      screenHeight: null,
      confirmationMs: null,
      applyMs: null,
      inputMethod: null,
      error: null
    })
    setCaptureStatus('unknown')
    setCaptureStatusMessage(null)
    hasReceivedVideoFrameRef.current = false
    lastVideoFrameAtRef.current = null
    renderedFrameCountRef.current = 0
    setRetryVersion((version) => version + 1)
  }, [clearVideoReconfigurationTimeout])

  const canControl =
    (session.permission === 'OWNER' ||
      session.permission === 'CONTROL' ||
      session.permission === 'ADMIN') &&
    (session.device.operatingSystem === 'Linux' || session.device.operatingSystem === 'Windows')

  useEffect(() => {
    let active = true
    let peer: WebRtcSession | null = null
    let started = false
    let assembly: FrameAssembly | null = null
    let completedFrameCount = 0
    let previousStats: {
      timestamp: number
      bytesReceived: number
      framesReceived: number
      framesDecoded: number
      packetsLost: number
      retransmittedPacketsReceived: number
      jitterBufferDelay: number
      jitterBufferEmittedCount: number
      totalDecodeTime: number
      renderedFrames: number
    } | null = null
    let statsTimer: number | null = null
    let statsInFlight = false

    const receivePointerAcknowledgement = (payload: string): void => {
      try {
        const value: unknown = JSON.parse(payload)
        if (!isRecord(value) || value.type !== 'remote-pointer-ack') return
        const sequence = numberOrNull(value.seq)
        if (sequence !== null && sequence < pointerSequence.current) return
        const sentAtMs = numberOrNull(value.clientSentAtMs)
        const receivedAtMs = Date.now()
        const status =
          value.status === 'position' ||
          value.status === 'applied' ||
          value.status === 'denied' ||
          value.status === 'disabled' ||
          value.status === 'error'
            ? value.status
            : numberOrNull(value.appliedX) !== null && numberOrNull(value.appliedY) !== null
              ? 'applied'
              : 'error'
        setPointerDiagnostics((current) => ({
          ...current,
          status,
          sequence,
          requestedX: numberOrNull(value.requestedX),
          requestedY: numberOrNull(value.requestedY),
          appliedX: numberOrNull(value.appliedX),
          appliedY: numberOrNull(value.appliedY),
          screenWidth: numberOrNull(value.screenWidth),
          screenHeight: numberOrNull(value.screenHeight),
          confirmationMs: sentAtMs === null ? null : Math.max(0, receivedAtMs - sentAtMs),
          applyMs: numberOrNull(value.receiveToApplyMs),
          inputMethod: stringOrNull(value.inputMethod),
          error: stringOrNull(value.error)
        }))
      } catch {
        console.warn('[JRemote Desktop] Se ignoró una confirmación de puntero inválida.')
      }
    }

    const lanConnection = session.lanConnection
    const transport = new WebSocketSignalingTransport(
      lanConnection
        ? `ws://${lanConnection.ipAddress}:48764`
        : connectionsService.signalingUrl(session.id),
      session.id,
      (error) => {
        if (!active) return
        setState('failed')
        setSignalingState('failed')
        onError(error.message)
      },
      lanConnection
        ? {
            hostFingerprint: lanConnection.fingerprint,
            hostPublicKey: lanConnection.publicKey,
            peerName: lanConnection.requesterName,
            getIdentity: async () => {
              if (!window.jremote) throw new Error('El agente local no está disponible.')
              return window.jremote.getLanIdentity()
            },
            signMessage: async (message) => {
              if (!window.jremote) throw new Error('El agente local no está disponible.')
              return window.jremote.signLanMessage(message)
            }
          }
        : undefined
    )

    const onDataChannel = (channel: RTCDataChannel): void => {
      if (!active) {
        channel.close()
        return
      }
      if (channel.label === wallpaperChannelLabel) {
        channel.binaryType = 'arraybuffer'
        const sendLocalWallpaper = async (): Promise<void> => {
          if (!session.sourceDeviceId) {
            console.warn(
              '[JRemote Desktop] No se envió el fondo local porque no se encontró el ID del equipo registrado.'
            )
            return
          }
          if (!window.jremote || channel.readyState !== 'open') return
          const jpegBase64 = await window.jremote.getLocalWallpaper()
          if (!jpegBase64 || !active || channel.readyState !== 'open') return
          const jpeg = decodeBase64(jpegBase64)
          if (!jpeg || !isValidWallpaper(jpeg)) {
            console.warn('[JRemote Desktop] El agente local devolvió una miniatura no válida.')
            return
          }
          channel.send(
            JSON.stringify({
              type: 'wallpaper-meta',
              version: 1,
              deviceId: session.sourceDeviceId
            })
          )
          const jpegBuffer = new ArrayBuffer(jpeg.byteLength)
          new Uint8Array(jpegBuffer).set(jpeg)
          channel.send(jpegBuffer)
        }
        const receiveWallpaper = async (data: unknown): Promise<void> => {
          const buffer =
            data instanceof ArrayBuffer
              ? data
              : data instanceof Blob
                ? await data.arrayBuffer()
                : null
          if (!buffer || !isValidWallpaper(new Uint8Array(buffer))) {
            console.warn('[JRemote Desktop] Se ignoró una imagen de fondo remota no válida.')
            return
          }
          if (!window.jremote) return
          await window.jremote.saveWallpaper(
            session.device.id,
            encodeBase64(new Uint8Array(buffer))
          )
          notifyWallpaperUpdated(session.device.id)
          console.info(`[JRemote Desktop] Se guardó el fondo de ${session.device.name}.`)
        }
        channel.addEventListener('open', () => {
          void sendLocalWallpaper().catch((error: unknown) => {
            console.warn('[JRemote Desktop] No se pudo enviar el fondo local.', error)
          })
        })
        channel.addEventListener('message', (event: MessageEvent<unknown>) => {
          if (!active) return
          void receiveWallpaper(event.data).catch((error: unknown) => {
            console.warn('[JRemote Desktop] No se pudo guardar el fondo recibido.', error)
          })
        })
        channel.addEventListener('error', () => {
          if (active) console.warn('[JRemote Desktop] Falló el canal de intercambio de fondos.')
        })
        return
      }
      if (channel.label === pointerChannelLabel) {
        pointerChannel.current = channel
        setPointerDiagnostics((current) => ({ ...current, channelState: channel.readyState }))
        channel.addEventListener('open', () => {
          setPointerDiagnostics((current) => ({ ...current, channelState: 'open' }))
        })
        channel.addEventListener('close', () => {
          if (pointerChannel.current === channel) pointerChannel.current = null
          setPointerDiagnostics((current) => ({ ...current, channelState: 'closed' }))
        })
        channel.addEventListener('message', (event: MessageEvent<unknown>) => {
          if (active && typeof event.data === 'string') {
            receivePointerAcknowledgement(event.data)
          }
        })
        return
      }
      if (channel.label !== screenChannelLabel) {
        channel.close()
        onError(`El agente abrió un canal de datos desconocido: ${channel.label}`)
        return
      }

      screenChannel.current = channel
      setScreenChannelState(channel.readyState)
      channel.binaryType = 'arraybuffer'
      channel.addEventListener('open', () => {
        setScreenChannelState('open')
        if (channel.readyState !== 'open') return
        try {
          channel.send(JSON.stringify({ type: 'video-settings', ...videoSettingsRef.current }))
        } catch (error) {
          onError(error instanceof Error ? error.message : 'No se pudo configurar el vídeo remoto.')
        }
      })
      channel.addEventListener('close', () => {
        if (screenChannel.current === channel) screenChannel.current = null
        setScreenChannelState('closed')
        setInputStatus('disabled')
        clearVideoReconfigurationTimeout()
        videoSettingsPendingRef.current = false
        setIsVideoReconfiguring(false)
      })
      channel.addEventListener('error', () => {
        if (!active || channel.readyState !== 'open' || peer?.connectionState === 'closed') return
        onError('Se produjo un error en el canal de vídeo remoto.')
      })
      channel.addEventListener('message', (event: MessageEvent<unknown>) => {
        if (!active) return
        const payload = event.data
        if (payload instanceof Blob) {
          void payload.arrayBuffer().then((buffer) => receiveBinary(buffer))
          return
        }
        if (typeof payload === 'string') {
          receiveControl(payload)
          return
        }
        if (payload instanceof ArrayBuffer) receiveBinary(payload)
      })
    }

    const receiveControl = (payload: string): void => {
      try {
        const message: unknown = JSON.parse(payload)
        if (typeof message !== 'object' || message === null || !('type' in message)) return
        const control = message as Record<string, unknown>
        if (control.type === 'remote-pointer-ack') {
          receivePointerAcknowledgement(payload)
        } else if (control.type === 'remote-input-status') {
          if (control.keyboardProtocol === 'usb-hid-evdev')
            keyboardProtocol.current = 'usb-hid-evdev'
          if (
            control.state === 'requesting' ||
            control.state === 'ready' ||
            control.state === 'disabled' ||
            control.state === 'denied' ||
            control.state === 'error'
          ) {
            setInputStatus(control.state)
          }
        } else if (control.type === 'video-mode') {
          if (control.mode === 'h264' || control.mode === 'jpeg') {
            setMetrics((current) => ({
              ...current,
              codec: control.mode === 'h264' ? 'H.264 / RTP' : 'JPEG / DataChannel',
              encoder: typeof control.encoder === 'string' ? control.encoder : current.encoder,
              bitrateControl:
                typeof control.bitrateControl === 'string'
                  ? control.bitrateControl
                  : current.bitrateControl
            }))
          } else {
            clearVideoReconfigurationTimeout()
            setMetrics((current) => ({
              ...current,
              codec: 'H.264 no disponible',
              encoder: control.mode === 'unavailable' ? '—' : current.encoder
            }))
            videoSettingsPendingRef.current = false
            setIsVideoReconfiguring(false)
            if (control.mode === 'unavailable' && typeof control.reason === 'string') {
              onError(`El agente no pudo iniciar el vídeo: ${control.reason}`)
            }
          }
        } else if (control.type === 'video-stats') {
          setMetrics((current) => ({
            ...current,
            captureFps: numberOrNull(control.captureFps) ?? current.captureFps,
            targetFps: numberOrNull(control.targetFps) ?? current.targetFps,
            encodedFps: numberOrNull(control.encodedFps) ?? current.encodedFps,
            rtpSentFps: numberOrNull(control.rtpSentFps) ?? current.rtpSentFps,
            encoderQueueMs: numberOrNull(control.encoderQueueMsAvg) ?? current.encoderQueueMs,
            scaleMs: numberOrNull(control.scaleMsAvg) ?? current.scaleMs,
            conversionMs: numberOrNull(control.conversionMsAvg) ?? current.conversionMs,
            encodeMs: numberOrNull(control.encodeMsAvg) ?? current.encodeMs,
            encoderPipelineMs:
              numberOrNull(control.encoderPipelineMsAvg) ?? current.encoderPipelineMs,
            rtpWriteMs: numberOrNull(control.rtpWriteMsAvg) ?? current.rtpWriteMs,
            captureWaitMs: numberOrNull(control.frameWaitMsAvg) ?? current.captureWaitMs,
            encoderSubmitMs: numberOrNull(control.encoderSubmitMsAvg) ?? current.encoderSubmitMs,
            targetBitrateKbps:
              numberOrNull(control.targetBitrateBps) === null
                ? current.targetBitrateKbps
                : Number(control.targetBitrateBps) / 1000,
            encoder: typeof control.encoder === 'string' ? control.encoder : current.encoder,
            bitrateControl:
              typeof control.bitrateControl === 'string'
                ? control.bitrateControl
                : current.bitrateControl,
            cpuUsagePercent: numberOrNull(control.processCpuPercent) ?? current.cpuUsagePercent,
            gpuUsagePercent: numberOrNull(control.gpuUsagePercent) ?? current.gpuUsagePercent
          }))
          const diagnostics = parseCaptureDiagnostics(control.captureDiagnostics)
          if (diagnostics) setCaptureDiagnostics(diagnostics)
        } else if (control.type === 'capture-status') {
          if (
            control.state === 'ready' ||
            control.state === 'recovering' ||
            control.state === 'unavailable'
          ) {
            setCaptureStatus(control.state)
            setCaptureStatusMessage(typeof control.reason === 'string' ? control.reason : null)
          }
          const diagnostics = parseCaptureDiagnostics(control.captureDiagnostics)
          if (diagnostics) setCaptureDiagnostics(diagnostics)
        } else if (control.type === 'agent-progress') {
          const progress = parseAgentProgressEvent(control)
          if (!progress) {
            console.warn('[JRemote Desktop] Se ignoró un evento de progreso del agente no válido.')
            return
          }
          if (progress.stage === 'agent-pairing' && progress.status === 'completed') {
            setAgentPaired(true)
          }
          setAgentProgressEvents((current) => {
            if (current.some((event) => event.sequence === progress.sequence)) return current
            return [...current, { ...progress, receivedAtMs: Date.now() }]
              .sort((left, right) => left.sequence - right.sequence)
              .slice(-maxAgentProgressEvents)
          })
        }
      } catch {
        console.warn('[JRemote Desktop] Se ignoró un mensaje de control inválido.')
      }
    }

    const receiveBinary = (buffer: ArrayBuffer): void => {
      if (buffer.byteLength > 0 && new Uint8Array(buffer)[0] === 0x7b) {
        try {
          const value: unknown = JSON.parse(new TextDecoder().decode(buffer))
          if (
            typeof value === 'object' &&
            value !== null &&
            'type' in value &&
            typeof value.type === 'string' &&
            (value.type === 'remote-input-status' ||
              value.type === 'agent-progress' ||
              value.type === 'capture-status' ||
              value.type === 'video-mode' ||
              value.type === 'video-stats')
          ) {
            receiveControl(new TextDecoder().decode(buffer))
            return
          }
        } catch {
          // A frame chunk can begin with the same byte; it is validated as a frame below.
        }
      }
      if (!active || buffer.byteLength < 9) return
      const view = new DataView(buffer)
      const frameId = view.getUint32(0)
      const chunkIndex = view.getUint16(4)
      const chunkCount = view.getUint16(6)
      const chunk = buffer.slice(8)
      if (
        chunkCount === 0 ||
        chunkCount > 256 ||
        chunkIndex >= chunkCount ||
        chunk.byteLength > 16 * 1024
      ) {
        onError('El agente envió un fragmento de imagen no válido.')
        return
      }
      if (!assembly || assembly.id !== frameId || assembly.chunks.length !== chunkCount) {
        assembly = {
          id: frameId,
          chunks: Array.from({ length: chunkCount }, () => null),
          received: 0,
          bytes: 0
        }
      }
      if (assembly.chunks[chunkIndex] !== null) return
      assembly.chunks[chunkIndex] = chunk
      assembly.received += 1
      assembly.bytes += chunk.byteLength
      if (assembly.bytes > 4 * 1024 * 1024) {
        assembly = null
        onError('La imagen recibida supera el tamaño máximo permitido.')
        return
      }
      if (assembly.received !== chunkCount) return

      const chunks = assembly.chunks.filter((chunk): chunk is ArrayBuffer => chunk !== null)
      const url = URL.createObjectURL(new Blob(chunks, { type: 'image/jpeg' }))
      assembly = null
      completedFrameCount += 1
      markVideoFramePresented()
      if (currentFrameUrl.current) URL.revokeObjectURL(currentFrameUrl.current)
      currentFrameUrl.current = url
      setFrameUrl(url)
    }

    const unsubscribe = transport.subscribe((message) => {
      if (!active || message.sessionId !== session.id) return
      if (message.type === 'error') {
        setState('failed')
        setSignalingState('failed')
        onError(message.message)
        peer?.close()
        transport.close()
        return
      }
      if (message.type === 'peer-state') {
        if (message.state === 'connected') setState('connected')
        else {
          setState('failed')
          onError(message.message ?? 'No se pudo establecer la conexión WebRTC.')
        }
        return
      }
      if (message.type === 'close') {
        setState('closed')
        setSignalingState('failed')
        if (message.reason !== 'session-ended') {
          onError(message.message ?? 'La sesión remota se cerró.')
        }
        peer?.close()
        transport.close()
        return
      }
      if (message.type !== 'ready' || started) return

      started = true
      setAgentPaired(true)
      peer = new WebRtcSession(
        session.id,
        transport,
        {
          onStream: (remoteStream) => {
            if (!active) return
            remoteStreamRef.current = remoteStream
            setStream(remoteStream)
            if (currentFrameUrl.current) URL.revokeObjectURL(currentFrameUrl.current)
            currentFrameUrl.current = null
            setFrameUrl(null)
          },
          onDataChannel,
          onStateChange: (connectionState) => {
            setPeerState(connectionState)
            if (connectionState === 'connected') setState('connected')
            else if (connectionState === 'failed' || connectionState === 'closed') {
              setState(connectionState)
            }
          },
          onError: (error) => {
            if (active) onError(error.message)
          }
        },
        { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
      )
      peerRef.current = peer
      peer.createDataChannel(screenChannelLabel)
      peer.createDataChannel(pointerChannelLabel, { ordered: false, maxRetransmits: 0 })
      peer.createDataChannel(wallpaperChannelLabel)
      statsTimer = window.setInterval(() => {
        const currentPeer = peer
        if (!active) return
        const lastFrameAt = lastVideoFrameAtRef.current
        const frameAge = lastFrameAt === null ? null : Date.now() - lastFrameAt
        const isLive =
          currentPeer?.connectionState === 'connected' && frameAge !== null && frameAge <= 3000
        setFrameStatus((current) =>
          current.lastFrameAgeMs === frameAge &&
          current.isLive === isLive &&
          current.hasReceived === hasReceivedVideoFrameRef.current
            ? current
            : {
                hasReceived: hasReceivedVideoFrameRef.current,
                isLive,
                lastFrameAgeMs: frameAge
              }
        )
        if (!currentPeer || statsInFlight) return
        statsInFlight = true
        void currentPeer
          .getStats()
          .then((report) => {
            if (!active) return
            const inbound = Array.from(report.values()).find(
              (stat) => stat.type === 'inbound-rtp' && 'kind' in stat && stat.kind === 'video'
            )
            const transportStats = Array.from(report.values()).find(
              (stat) => stat.type === 'transport'
            )
            const candidatePair = transportStats?.selectedCandidatePairId
              ? report.get(transportStats.selectedCandidatePairId)
              : undefined
            const localCandidate =
              candidatePair?.type === 'candidate-pair'
                ? report.get(candidatePair.localCandidateId)
                : undefined
            const remoteCandidate =
              candidatePair?.type === 'candidate-pair'
                ? report.get(candidatePair.remoteCandidateId)
                : undefined
            const codecStats = inbound?.codecId ? report.get(inbound.codecId) : undefined
            const dataChannelStats = Array.from(report.values()).find(
              (stat) =>
                stat.type === 'data-channel' && 'label' in stat && stat.label === screenChannelLabel
            )
            const bytesReceived =
              inbound?.bytesReceived ??
              (dataChannelStats && 'bytesReceived' in dataChannelStats
                ? dataChannelStats.bytesReceived
                : 0)
            const framesReceived =
              inbound && 'framesReceived' in inbound ? inbound.framesReceived : completedFrameCount
            const framesDecoded = inbound && 'framesDecoded' in inbound ? inbound.framesDecoded : 0
            const packetsLost = inbound?.packetsLost ?? 0
            const retransmittedPacketsReceived =
              inbound && 'retransmittedPacketsReceived' in inbound
                ? inbound.retransmittedPacketsReceived
                : 0
            const jitterBufferDelay =
              inbound && 'jitterBufferDelay' in inbound ? inbound.jitterBufferDelay : 0
            const jitterBufferEmittedCount =
              inbound && 'jitterBufferEmittedCount' in inbound
                ? inbound.jitterBufferEmittedCount
                : 0
            const totalDecodeTime =
              inbound && 'totalDecodeTime' in inbound ? inbound.totalDecodeTime : 0
            const inboundAudio = Array.from(report.values()).find(
              (stat) => stat.type === 'inbound-rtp' && 'kind' in stat && stat.kind === 'audio'
            )
            const audioJitterBufferMs =
              inboundAudio &&
              'jitterBufferDelay' in inboundAudio &&
              'jitterBufferEmittedCount' in inboundAudio &&
              inboundAudio.jitterBufferEmittedCount > 0
                ? (inboundAudio.jitterBufferDelay / inboundAudio.jitterBufferEmittedCount) * 1000
                : null
            const videoJitterMs =
              inbound && 'jitter' in inbound && typeof inbound.jitter === 'number'
                ? inbound.jitter * 1000
                : null
            const videoJitterBufferMs =
              jitterBufferEmittedCount > 0
                ? (jitterBufferDelay / jitterBufferEmittedCount) * 1000
                : null
            const decoder =
              inbound && 'decoderImplementation' in inbound
                ? String(inbound.decoderImplementation)
                : '—'
            const now = performance.now()
            const codec =
              codecStats?.type === 'codec' && 'mimeType' in codecStats
                ? String(codecStats.mimeType)
                : '—'
            const candidateType =
              localCandidate?.type === 'local-candidate' &&
              remoteCandidate?.type === 'remote-candidate'
                ? `${localCandidate.candidateType} ↔ ${remoteCandidate.candidateType}`
                : '—'
            const rttMs =
              candidatePair?.type === 'candidate-pair' &&
              typeof candidatePair.currentRoundTripTime === 'number'
                ? candidatePair.currentRoundTripTime * 1000
                : null

            const previous = previousStats
            if (previous) {
              const seconds = Math.max((now - previous.timestamp) / 1000, 0.001)
              const decodeMs = framesDecoded > 0 ? (totalDecodeTime / framesDecoded) * 1000 : null
              setMetrics((current) => ({
                ...current,
                receivedFps: Math.max(0, (framesReceived - previous.framesReceived) / seconds),
                decodedFps: Math.max(0, (framesDecoded - previous.framesDecoded) / seconds),
                renderedFps: Math.max(
                  0,
                  (renderedFrameCountRef.current - previous.renderedFrames) / seconds
                ),
                bitrateKbps: Math.max(
                  0,
                  ((bytesReceived - previous.bytesReceived) * 8) / seconds / 1000
                ),
                lostPacketsPerSecond: Math.max(0, (packetsLost - previous.packetsLost) / seconds),
                retransmittedPacketsPerSecond: Math.max(
                  0,
                  (retransmittedPacketsReceived - previous.retransmittedPacketsReceived) / seconds
                ),
                rttMs,
                audioJitterBufferMs,
                videoJitterMs,
                videoJitterBufferMs,
                decodeMs,
                decoder,
                candidateType,
                codec
              }))
            }
            previousStats = {
              timestamp: now,
              bytesReceived,
              framesReceived,
              framesDecoded,
              packetsLost,
              retransmittedPacketsReceived,
              jitterBufferDelay,
              jitterBufferEmittedCount,
              totalDecodeTime,
              renderedFrames: renderedFrameCountRef.current
            }
          })
          .catch((error: unknown) => {
            console.warn('[JRemote Desktop] No se pudieron consultar métricas WebRTC.', error)
          })
          .finally(() => {
            statsInFlight = false
          })
      }, 1000)
      void peer.createOffer(transport).catch((error: unknown) => {
        if (!active) return
        setState('failed')
        onError(error instanceof Error ? error.message : 'No se pudo iniciar WebRTC.')
      })
    })

    void transport
      .connect()
      .then(() => {
        if (active) {
          setState('connecting')
          setSignalingState('connected')
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setState('failed')
          setSignalingState('failed')
          onError(error instanceof Error ? error.message : 'No se pudo conectar con señalización.')
        }
      })

    return () => {
      active = false
      clearVideoReconfigurationTimeout()
      unsubscribe()
      peer?.close()
      peerRef.current = null
      screenChannel.current = null
      pointerChannel.current = null
      if (statsTimer !== null) window.clearInterval(statsTimer)
      transport.close()
      remoteStreamRef.current?.getTracks().forEach((track) => track.stop())
      remoteStreamRef.current = null
      if (pointerFrame.current !== null) window.cancelAnimationFrame(pointerFrame.current)
      pendingPointer.current = null
      if (currentFrameUrl.current) URL.revokeObjectURL(currentFrameUrl.current)
      currentFrameUrl.current = null
      setFrameUrl(null)
    }
  }, [
    clearVideoReconfigurationTimeout,
    markVideoFramePresented,
    session.device.id,
    session.device.name,
    session.id,
    session.lanConnection?.fingerprint,
    session.lanConnection?.ipAddress,
    session.lanConnection?.publicKey,
    session.lanConnection?.requesterName,
    session.sourceDeviceId,
    onError,
    retryVersion
  ])

  const sendRemoteInput = useCallback(
    (action: string, fields: Record<string, string | number | boolean> = {}): boolean => {
      const channel = screenChannel.current
      if (!channel || channel.readyState !== 'open') return false
      try {
        channel.send(
          JSON.stringify({
            type: 'remote-input',
            v: 1,
            seq: ++sendSequence.current,
            action,
            ...fields
          })
        )
        return true
      } catch (error) {
        onError(error instanceof Error ? error.message : 'No se pudo enviar el control remoto.')
        return false
      }
    },
    [onError]
  )

  const toggleControl = useCallback(
    (cursorMode: RemoteCursorMode = 'smooth'): void => {
      if (!canControl) {
        onError(
          session.permission === 'VIEW'
            ? 'Tu permiso solo permite visualizar el equipo remoto.'
            : 'El control remoto está disponible actualmente para agentes Linux y Windows.'
        )
        return
      }
      if (inputStatus === 'ready' || inputStatus === 'requesting') {
        if (sendRemoteInput('disable')) setInputStatus('disabled')
        return
      }
      const fields: Record<string, string | number | boolean> =
        session.device.operatingSystem === 'Windows' ? { cursorMode } : {}
      if (!sendRemoteInput('enable', fields)) {
        onError('El canal WebRTC no está disponible para solicitar control.')
        return
      }
      setInputStatus('requesting')
    },
    [
      canControl,
      inputStatus,
      onError,
      sendRemoteInput,
      session.device.operatingSystem,
      session.permission
    ]
  )

  const sendPointerMove = useCallback(
    (x: number, y: number): void => {
      const channel = pointerChannel.current
      if (inputStatus !== 'ready' || !channel || channel.readyState !== 'open') return
      pendingPointer.current = { x, y }
      if (pointerFrame.current !== null) return
      pointerFrame.current = window.requestAnimationFrame(() => {
        pointerFrame.current = null
        const current = pendingPointer.current
        if (!current || channel.readyState !== 'open') return
        try {
          const sequence = ++pointerSequence.current
          const sentAtMs = Date.now()
          channel.send(
            JSON.stringify({
              type: 'remote-pointer',
              v: 1,
              seq: sequence,
              x: current.x,
              y: current.y,
              sentAtMs
            })
          )
          if (sentAtMs - pointerDiagnosticUpdatedAtRef.current >= 250) {
            pointerDiagnosticUpdatedAtRef.current = sentAtMs
            setPointerDiagnostics((diagnostics) => ({
              ...diagnostics,
              status: 'sent',
              sequence,
              requestedX: current.x,
              requestedY: current.y,
              error: null
            }))
          }
        } catch (error) {
          onError(
            error instanceof Error ? error.message : 'No se pudo enviar la posición del puntero.'
          )
        }
      })
    },
    [inputStatus, onError]
  )

  const sendPointerButton = useCallback(
    (button: number, pressed: boolean): boolean => {
      if (inputStatus !== 'ready' || button < 0 || button > 2) return false
      return sendRemoteInput('pointer-button', { button, pressed })
    },
    [inputStatus, sendRemoteInput]
  )

  const sendPointerScroll = useCallback(
    (dx: number, dy: number, finish: boolean): void => {
      if (inputStatus === 'ready') {
        sendRemoteInput('pointer-scroll', { dx, dy, finish })
      }
    },
    [inputStatus, sendRemoteInput]
  )

  const sendKey = useCallback(
    (code: string, pressed: boolean): boolean => {
      if (inputStatus !== 'ready') return false
      const usage = keyboardProtocol.current === 'usb-hid-evdev' ? keyboardHidUsage(code) : null
      return usage === null
        ? sendRemoteInput('keyboard-key', { code, pressed })
        : sendRemoteInput('keyboard-key-hid', { usage, pressed })
    },
    [inputStatus, sendRemoteInput]
  )

  return {
    stream,
    frameUrl,
    state,
    signalingState,
    agentPaired,
    peerState,
    screenChannelState,
    videoSettings,
    setVideoSettings,
    isVideoReconfiguring,
    markVideoFramePresented,
    metrics,
    frameStatus,
    agentProgressEvents,
    captureDiagnostics,
    pointerDiagnostics,
    captureStatus,
    captureStatusMessage,
    retry,
    inputStatus,
    canControl,
    toggleControl,
    sendPointerMove,
    sendPointerButton,
    sendPointerScroll,
    sendKey
  }
}

function decodeBase64(value: string): Uint8Array | null {
  if (
    value.length > Math.ceil((maxWallpaperBytes * 4) / 3) ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    return null
  }
  const binary = window.atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return window.btoa(binary)
}

function isValidWallpaper(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 3 &&
    bytes.length <= maxWallpaperBytes &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
}
