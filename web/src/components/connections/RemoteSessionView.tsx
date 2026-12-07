'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import type { RemoteSession } from '@/types/domain'
import { backendCapabilities } from '@/services'
import { connectionsService } from '@/services/connections.service'
import { WebRtcSession } from '@/services/webrtc/session'
import { WebSocketSignalingTransport } from '@/services/webrtc/websocket-signaling'
import { useRemoteData } from '@/hooks/useRemoteData'
import { useAppContext } from '@/components/providers/AppProviders'
import { EmptyState } from '@/components/ui/EmptyState'
import { Icon } from '@/components/ui/Icon'

const screenChannelLabel = 'jremote-screen-v1'
const pointerChannelLabel = 'jremote-pointer-v1'
type SignalingState = 'connecting' | 'connected' | 'paired' | 'failed' | 'closed'
type VideoMode = 'waiting' | 'h264' | 'jpeg' | 'unavailable'
type VideoResolution = 360 | 480 | 720 | 900 | 1080
type VideoFps = 15 | 24 | 30 | 45 | 60
type RemoteInputStatus = 'disabled' | 'requesting' | 'ready' | 'denied' | 'error'

interface VideoSettingsPreference {
  height: VideoResolution
  fps: VideoFps
}

const defaultVideoSettings: VideoSettingsPreference = { height: 1080, fps: 30 }
const videoSettingsStorageKey = 'jremote.video-settings.v1'
let videoSettingsSnapshot = defaultVideoSettings
let videoSettingsInitialized = false
const videoSettingsListeners = new Set<() => void>()

function subscribeToVideoSettings(listener: () => void): () => void {
  videoSettingsListeners.add(listener)
  return () => videoSettingsListeners.delete(listener)
}

function getVideoSettingsSnapshot(): VideoSettingsPreference {
  return videoSettingsSnapshot
}

function getServerVideoSettingsSnapshot(): VideoSettingsPreference {
  return defaultVideoSettings
}

function notifyVideoSettingsChanged(): void {
  for (const listener of videoSettingsListeners) listener()
}

function loadVideoSettingsPreference(): void {
  if (videoSettingsInitialized) return
  videoSettingsInitialized = true
  try {
    const saved = window.localStorage.getItem(videoSettingsStorageKey)
    if (!saved) return
    const parsed: unknown = JSON.parse(saved)
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('height' in parsed) ||
      !('fps' in parsed)
    ) {
      console.warn('[JRemote visor] configuración de vídeo guardada no válida; se usarán los valores predeterminados.')
      return
    }
    const height = parseVideoResolution(String(parsed.height))
    const fps = parseVideoFps(String(parsed.fps))
    if (!height || !fps) {
      console.warn('[JRemote visor] configuración de vídeo guardada no compatible; se usarán los valores predeterminados.')
      return
    }
    videoSettingsSnapshot = { height, fps }
    notifyVideoSettingsChanged()
  } catch (cause) {
    console.warn('[JRemote visor] no se pudo cargar la configuración de vídeo guardada', {
      error: cause instanceof Error ? cause.message : String(cause)
    })
  }
}

function updateVideoSettingsPreference(height: VideoResolution, fps: VideoFps): void {
  videoSettingsInitialized = true
  videoSettingsSnapshot = { height, fps }
  notifyVideoSettingsChanged()
  try {
    window.localStorage.setItem(videoSettingsStorageKey, JSON.stringify(videoSettingsSnapshot))
  } catch (cause) {
    console.warn('[JRemote visor] no se pudo guardar la configuración de vídeo', {
      error: cause instanceof Error ? cause.message : String(cause)
    })
  }
}

interface FrameAssembly {
  id: number
  chunks: Array<ArrayBuffer | null>
  received: number
  byteLength: number
}

interface StreamMetrics {
  captureFps: number
  targetFps: number
  encodedFps: number
  rtpSentFps: number
  receivedFps: number
  decodedFps: number
  renderedFps: number
  droppedFrames: number
  bitrateKbps: number
  lostPacketsPerSecond: number
  retransmittedPacketsPerSecond: number
  rttMs: number | null
  audioJitterBufferMs: number | null
  videoJitterMs: number | null
  videoJitterBufferMs: number | null
  captureWaitMs: number
  encoderSubmitMs: number
  encoderQueueMs: number
  scaleMs: number
  conversionMs: number
  encodeMs: number
  encoderPipelineMs: number
  rtpWriteMs: number
  candidateType: string
  codec: string
  encoder: string
  bitrateControl: string
  decoder: string
  decodeMs: number | null
  cpuUsagePercent: number | null
  gpuUsagePercent: number | null
}

interface CaptureDiagnostics {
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
}

function parseCaptureDiagnostics(value: unknown): CaptureDiagnostics | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const numberOrNull = (field: unknown): number | null =>
    typeof field === 'number' && Number.isFinite(field) ? field : null
  const booleanOrNull = (field: unknown): boolean | null =>
    typeof field === 'boolean' ? field : null
  const stringOrNull = (field: unknown): string | null =>
    typeof field === 'string' ? field : null
  return {
    streamState: stringOrNull(record.streamState),
    nodeId: numberOrNull(record.nodeId),
    framesReceived: numberOrNull(record.framesReceived) ?? 0,
    framesPerSecond: numberOrNull(record.framesPerSecond) ?? 0,
    lastFrameAgeMs: numberOrNull(record.lastFrameAgeMs),
    bufferErrors: numberOrNull(record.bufferErrors) ?? 0,
    emptyDequeues: numberOrNull(record.emptyDequeues) ?? 0,
    lastError: stringOrNull(record.lastError),
    successfulRecoveries: numberOrNull(record.successfulRecoveries) ?? 0,
    lastRecoveryMs: numberOrNull(record.lastRecoveryMs),
    portalSessionClosed: booleanOrNull(record.portalSessionClosed),
    portalPersistenceStatus: stringOrNull(record.portalPersistenceStatus),
    screenLocked: booleanOrNull(record.screenLocked),
    displayPowerSaveMode: numberOrNull(record.displayPowerSaveMode),
    systemSuspended: booleanOrNull(record.systemSuspended),
    loginSessionActive: booleanOrNull(record.loginSessionActive)
  }
}

interface PointerDiagnostics {
  eventFrequencyHz: number
  coalescedEvents: number
  pendingBytes: number
  confirmationMs: number | null
  applyMs: number | null
  positionErrorPx: number | null
}

interface PointerPosition {
  x: number
  y: number
  sequence: number
  sentAtMs: number
}

interface RemoteSessionViewProps {
  deviceId: string
  sessionId: string | null
}

export function RemoteSessionView(props: RemoteSessionViewProps): React.JSX.Element {
  return <RemoteSessionViewContent key={props.sessionId ?? `device-${props.deviceId}`} {...props} />
}

function parseVideoResolution(value: string): VideoResolution | null {
  const resolution = Number(value)
  return resolution === 360 || resolution === 480 || resolution === 720 ||
    resolution === 900 || resolution === 1080
    ? resolution
    : null
}

function parseVideoFps(value: string): VideoFps | null {
  const fps = Number(value)
  return fps === 15 || fps === 24 || fps === 30 || fps === 45 || fps === 60
    ? fps
    : null
}

function keyboardHidUsage(code: string): number | null {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return 0x04 + letter[1].charCodeAt(0) - 'A'.charCodeAt(0)

  const digit = /^Digit([0-9])$/.exec(code)
  if (digit) return digit[1] === '0' ? 0x27 : 0x1d + Number(digit[1])

  const functionKey = /^F([1-9]|1[0-2])$/.exec(code)
  if (functionKey) return 0x39 + Number(functionKey[1])

  const extendedFunctionKey = /^F(1[3-9]|2[0-4])$/.exec(code)
  if (extendedFunctionKey) return 0x68 + Number(extendedFunctionKey[1]) - 13

  const numpadDigit = /^Numpad([0-9])$/.exec(code)
  if (numpadDigit) return numpadDigit[1] === '0' ? 0x62 : 0x58 + Number(numpadDigit[1])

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
    PrintScreen: 0x46,
    ScrollLock: 0x47,
    Pause: 0x48,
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
    NumLock: 0x53,
    NumpadDivide: 0x54,
    NumpadMultiply: 0x55,
    NumpadSubtract: 0x56,
    NumpadAdd: 0x57,
    NumpadEnter: 0x58,
    NumpadDecimal: 0x63,
    NumpadEqual: 0x67,
    NumpadComma: 0x85,
    IntlBackslash: 0x64,
    ContextMenu: 0x65,
    IntlRo: 0x87,
    KanaMode: 0x88,
    IntlYen: 0x89,
    Convert: 0x8a,
    NonConvert: 0x8b,
    Lang1: 0x90,
    Lang2: 0x91,
    Lang3: 0x92,
    Lang4: 0x93,
    Lang5: 0x94,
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

function videoContentRect(
  video: HTMLVideoElement,
  originalScale: boolean
): { left: number; top: number; width: number; height: number } | null {
  const { videoWidth, videoHeight } = video
  if (videoWidth <= 0 || videoHeight <= 0) return null
  const bounds = video.getBoundingClientRect()
  const aspectRatio = videoWidth / videoHeight
  const contentWidth = originalScale
    ? videoWidth
    : Math.min(bounds.width, bounds.height * aspectRatio)
  const contentHeight = originalScale
    ? videoHeight
    : Math.min(bounds.height, bounds.width / aspectRatio)
  return {
    left: bounds.left + (bounds.width - contentWidth) / 2,
    top: bounds.top + (bounds.height - contentHeight) / 2,
    width: contentWidth,
    height: contentHeight
  }
}

function normalizedPointerPosition(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
  originalScale: boolean
): { x: number; y: number } | null {
  const content = videoContentRect(video, originalScale)
  if (!content) return null
  const x = (clientX - content.left) / content.width
  const y = (clientY - content.top) / content.height
  if (x < 0 || x > 1 || y < 0 || y > 1) return null
  return { x, y }
}

function RemoteSessionViewContent({ deviceId, sessionId }: RemoteSessionViewProps): React.JSX.Element {
  const loadSession = useCallback(async (): Promise<RemoteSession> => {
    if (!sessionId) throw new Error('Falta el identificador de sesión. Inicia la conexión desde el panel JRemote.')
    return connectionsService.getSession(sessionId)
  }, [sessionId])
  const { data: session, error, loading, reload } = useRemoteData(loadSession, backendCapabilities.remoteSessions)
  const [frameUrl, setFrameUrl] = useState<string | null>(null)
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null)
  const [hasRemoteAudio, setHasRemoteAudio] = useState(false)
  const [audioEnabled, setAudioEnabled] = useState(false)
  const [audioVolume, setAudioVolume] = useState(1)
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false)
  const [remoteInputStatus, setRemoteInputStatus] = useState<RemoteInputStatus>('disabled')
  const [videoMode, setVideoMode] = useState<VideoMode>('waiting')
  const [videoStatusMessage, setVideoStatusMessage] = useState<string | null>(null)
  const [captureStatus, setCaptureStatus] = useState<'ready' | 'recovering' | 'unavailable'>('ready')
  const [captureStatusMessage, setCaptureStatusMessage] = useState<string | null>(null)
  const [captureDiagnostics, setCaptureDiagnostics] = useState<CaptureDiagnostics | null>(null)
  const [hasVideoFrame, setHasVideoFrame] = useState(false)
  const [isVideoReconfiguring, setIsVideoReconfiguring] = useState(false)
  const selectedVideoSettings = useSyncExternalStore(
    subscribeToVideoSettings,
    getVideoSettingsSnapshot,
    getServerVideoSettingsSnapshot
  )
  const selectedResolution = selectedVideoSettings.height
  const selectedFps = selectedVideoSettings.fps
  const [streamMetrics, setStreamMetrics] = useState<StreamMetrics>({
    captureFps: 0,
    targetFps: 30,
    encodedFps: 0,
    rtpSentFps: 0,
    receivedFps: 0,
    decodedFps: 0,
    renderedFps: 0,
    droppedFrames: 0,
    bitrateKbps: 0,
    lostPacketsPerSecond: 0,
    retransmittedPacketsPerSecond: 0,
    rttMs: null,
    audioJitterBufferMs: null,
    videoJitterMs: null,
    videoJitterBufferMs: null,
    captureWaitMs: 0,
    encoderSubmitMs: 0,
    encoderQueueMs: 0,
    scaleMs: 0,
    conversionMs: 0,
    encodeMs: 0,
    encoderPipelineMs: 0,
    rtpWriteMs: 0,
    candidateType: '—',
    codec: '—',
    encoder: '—',
    bitrateControl: '—',
    decoder: '—',
    decodeMs: null,
    cpuUsagePercent: null,
    gpuUsagePercent: null
  })
  const [streamError, setStreamError] = useState<string | null>(null)
  const [connectionState, setConnectionState] = useState<RTCPeerConnectionState>('new')
  const [signalingState, setSignalingState] = useState<SignalingState>('connecting')
  const [scale, setScale] = useState<'fit' | 'original'>('fit')
  const [fullScreen, setFullScreen] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const audioTrackRef = useRef<MediaStreamTrack | null>(null)
  const dataChannelRef = useRef<RTCDataChannel | null>(null)
  const pointerChannelRef = useRef<RTCDataChannel | null>(null)
  const pointerCursorRef = useRef<HTMLDivElement>(null)
  const pointerSequenceRef = useRef(0)
  const pointerEventCountRef = useRef(0)
  const pointerEventWindowRef = useRef(0)
  const wheelDeltaRef = useRef({ dx: 0, dy: 0 })
  const wheelFrameRef = useRef<number | null>(null)
  const wheelFinishTimerRef = useRef<number | null>(null)
  const latestPointerConfirmedRef = useRef<PointerPosition | null>(null)
  const latestPointerRef = useRef<{ position: { x: number; y: number }; sequence: number } | null>(null)
  const pointerFrameRef = useRef<number | null>(null)
  const [pointerDiagnostics, setPointerDiagnostics] = useState<PointerDiagnostics>({
    eventFrequencyHz: 0,
    coalescedEvents: 0,
    pendingBytes: 0,
    confirmationMs: null,
    applyMs: null,
    positionErrorPx: null
  })
  const frameUrlRef = useRef<string | null>(null)
  const renderedFrameCountRef = useRef(0)
  const videoSettingsRef = useRef<{ height: VideoResolution; fps: VideoFps }>({
    height: selectedResolution,
    fps: selectedFps
  })
  const videoSettingsPendingRef = useRef(false)
  const videoReconfigurationReadyRef = useRef(false)
  const inputSequenceRef = useRef(0)
  const pressedPointerButtonsRef = useRef(new Set<number>())
  const pressedKeysRef = useRef(new Set<string>())
  const remoteKeyboardProtocolRef = useRef<'legacy' | 'usb-hid-evdev'>('legacy')
  const { toast } = useAppContext()
  const router = useRouter()
  const sessionIdMismatch = Boolean(
    sessionId &&
    session &&
    sessionId.toLowerCase() !== session.id.toLowerCase()
  )
  const hasControlPermission = session?.permission === 'OWNER' ||
    session?.permission === 'CONTROL' ||
    session?.permission === 'ADMIN'
  const canControl = hasControlPermission && session?.operatingSystem === 'LINUX'
  const markVideoFramePresented = useCallback((): void => {
    setHasVideoFrame(true)
    setFrameUrl(null)
    setStreamError(null)
    if (!videoSettingsPendingRef.current || videoReconfigurationReadyRef.current) {
      setIsVideoReconfiguring(false)
      videoSettingsPendingRef.current = false
      videoReconfigurationReadyRef.current = false
    }
  }, [])

  const sendRemoteInput = (
    action: string,
    fields: Record<string, string | number | boolean> = {}
  ): boolean => {
    const channel = dataChannelRef.current
    if (!channel || channel.readyState !== 'open') return false
    try {
      channel.send(JSON.stringify({
        type: 'remote-input',
        v: 1,
        seq: ++inputSequenceRef.current,
        action,
        ...fields
      }))
      return true
    } catch (cause) {
      console.warn('[JRemote visor] no se pudo enviar entrada remota', {
        error: cause instanceof Error ? cause.message : String(cause)
      })
      return false
    }
  }

  useEffect(() => {
    videoSettingsRef.current = { height: selectedResolution, fps: selectedFps }
  }, [selectedResolution, selectedFps])

  useEffect(() => {
    loadVideoSettingsPreference()
  }, [])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.srcObject = remoteStream
    if (remoteStream) {
      void video.play().catch((cause: unknown) => {
        console.warn('[JRemote visor] reproducción automática pendiente', {
          error: cause instanceof Error ? cause.message : String(cause)
        })
      })
    }
    return () => {
      if (video.srcObject === remoteStream) video.srcObject = null
    }
  }, [remoteStream, videoMode])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !remoteStream || typeof video.requestVideoFrameCallback !== 'function') return

    let active = true
    let callbackId = 0
    renderedFrameCountRef.current = 0
    const onVideoFrame: VideoFrameRequestCallback = () => {
      if (!active) return
      renderedFrameCountRef.current += 1
      markVideoFramePresented()
      callbackId = video.requestVideoFrameCallback(onVideoFrame)
    }
    callbackId = video.requestVideoFrameCallback(onVideoFrame)

    return () => {
      active = false
      video.cancelVideoFrameCallback(callbackId)
    }
  }, [remoteStream, markVideoFramePresented])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = !audioEnabled
    video.volume = audioVolume
  }, [audioEnabled, audioVolume])

  useEffect(() => {
    const activeSessionId = session?.id
    if (!activeSessionId) return
    if (sessionId && activeSessionId.toLowerCase() !== sessionId.toLowerCase()) {
      console.error('[JRemote visor] el ID de sesión de la respuesta no coincide con la ruta', {
        routeSessionId: sessionId,
        responseSessionId: activeSessionId
      })
      return
    }
    if (
      session?.status === 'failed' ||
      session?.status === 'disconnected'
    ) return

    console.info('[JRemote visor] iniciando sesión con ID validado', { sessionId: activeSessionId })
    let active = true
    let peer: WebRtcSession | null = null
    let statsTimer: number | null = null
    let statsInFlight = false
    let started = false
    let completedFrames = 0
    let receivedChunks = 0
    let frameAssembly: FrameAssembly | null = null
    let previousStats: {
      timestamp: number
      bytesReceived: number
      framesReceived: number
      framesDecoded: number
      renderedFrames: number
      packetsLost: number
      retransmittedPacketsReceived: number
    } | null = null
    const transport = new WebSocketSignalingTransport(
      connectionsService.signalingUrl(activeSessionId),
      (cause) => {
        if (active) {
          console.error('[JRemote visor] falló la señalización', {
            sessionId: activeSessionId,
            error: cause.message
          })
          setSignalingState('failed')
          setStreamError(cause.message)
        }
      }
    )

    const onDataChannel = (channel: RTCDataChannel): void => {
      if (!active) {
        channel.close()
        return
      }
      console.info('[JRemote visor] canal de datos recibido', {
        sessionId: activeSessionId,
        label: channel.label,
        readyState: channel.readyState
      })
      if (channel.label === pointerChannelLabel) {
        pointerChannelRef.current = channel
        channel.addEventListener('close', () => {
          if (pointerChannelRef.current === channel) pointerChannelRef.current = null
        })
        channel.addEventListener('message', (event: MessageEvent<unknown>) => {
          if (!active || typeof event.data !== 'string') return
          try {
            const ack = JSON.parse(event.data) as Record<string, unknown>
            if (ack.type !== 'remote-pointer-ack') return
            const seq = typeof ack.seq === 'number' ? ack.seq : 0
            if (seq < pointerSequenceRef.current) return
            const confirmationMs = typeof ack.appliedAtUnixMs === 'number'
              && typeof ack.clientSentAtMs === 'number'
              ? Math.max(0, ack.appliedAtUnixMs - ack.clientSentAtMs)
              : null
            const applyMs = typeof ack.receiveToApplyMs === 'number'
              ? ack.receiveToApplyMs
              : null
            latestPointerConfirmedRef.current = {
              x: typeof ack.appliedX === 'number' ? ack.appliedX : 0,
              y: typeof ack.appliedY === 'number' ? ack.appliedY : 0,
              sequence: seq,
              sentAtMs: typeof ack.clientSentAtMs === 'number' ? ack.clientSentAtMs : 0
            }
            setPointerDiagnostics((current) => ({
              ...current,
              confirmationMs,
              applyMs,
              pendingBytes: channel.bufferedAmount,
              coalescedEvents: typeof ack.coalescedSincePrevious === 'number'
                ? current.coalescedEvents + ack.coalescedSincePrevious
                : current.coalescedEvents
            }))
          } catch {
            // Ignore malformed acknowledgements; a newer pointer update remains authoritative.
          }
        })
        return
      }
      if (channel.label !== screenChannelLabel) {
        console.error('[JRemote visor] etiqueta de canal de datos inesperada', {
          sessionId: activeSessionId,
          label: channel.label
        })
        setStreamError('El agente abrió un canal de datos no reconocido.')
        channel.close()
        return
      }
      dataChannelRef.current = channel
      channel.binaryType = 'arraybuffer'
      channel.addEventListener('open', () => {
        console.info('[JRemote visor] canal de datos abierto', { sessionId: activeSessionId })
        if (channel.readyState === 'open') {
          try {
            const { height, fps } = videoSettingsRef.current
            channel.send(JSON.stringify({
              type: 'video-settings',
              height,
              fps
            }))
          } catch (cause) {
            console.warn('[JRemote visor] no se pudo enviar la configuración inicial de vídeo', {
              sessionId: activeSessionId,
              error: cause instanceof Error ? cause.message : String(cause)
            })
          }
        }
      })
      channel.addEventListener('close', () => {
        if (dataChannelRef.current === channel) dataChannelRef.current = null
        setRemoteInputStatus('disabled')
        pressedPointerButtonsRef.current.clear()
        console.warn('[JRemote visor] canal de datos cerrado', {
          sessionId: activeSessionId,
          readyState: channel.readyState
        })
      })
      channel.addEventListener('error', () => {
        console.error('[JRemote visor] error en canal de datos', {
          sessionId: activeSessionId,
          readyState: channel.readyState
        })
      })
      const handleAgentControl = (control: Record<string, unknown>): boolean => {
        if (control.type === 'capture-status') {
          const diagnostics = parseCaptureDiagnostics(control.captureDiagnostics)
          if (diagnostics) setCaptureDiagnostics(diagnostics)
          if (control.state === 'ready') {
            setCaptureStatus('ready')
            setCaptureStatusMessage(null)
          } else if (control.state === 'recovering') {
            setCaptureStatus('recovering')
            setCaptureStatusMessage('PipeWire dejó de entregar frames. JRemote mantiene WebRTC e intenta recuperar la captura.')
          } else if (control.state === 'unavailable') {
            setCaptureStatus('unavailable')
            setCaptureStatusMessage(
              control.reason === 'portal-session-closed'
                ? 'GNOME cerró la sesión autorizada de captura; el vídeo requiere una nueva autorización.'
                : 'La captura no está disponible. JRemote mantiene la conexión y seguirá reintentando.'
            )
          } else {
            return false
          }
          return true
        }
        if (control.type === 'portal-persistence-status') {
          if (control.state === 'saved') {
            setVideoStatusMessage(
              'El token del portal quedó guardado de forma segura; JRemote intentará restaurar el permiso en futuras conexiones.'
            )
          } else if (control.state === 'unsupported') {
            setVideoStatusMessage(
              'El portal XDG no admite restaurar permisos persistentes; puede solicitar autorización en cada conexión.'
            )
          } else if (control.state === 'not-granted') {
            setVideoStatusMessage(
              'El portal no emitió un token persistente. La próxima conexión podría requerir autorización local.'
            )
          } else if (control.state === 'storage-unavailable') {
            setVideoStatusMessage(
              'No se pudo guardar el permiso del portal en el almacén seguro del usuario.'
            )
          }
          return true
        }
        if (control.type === 'remote-input-status') {
          if (control.keyboardProtocol === 'usb-hid-evdev') {
            remoteKeyboardProtocolRef.current = 'usb-hid-evdev'
          }
          if (
            control.state === 'requesting' ||
            control.state === 'ready' ||
            control.state === 'disabled' ||
            control.state === 'denied' ||
            control.state === 'error'
          ) {
            setRemoteInputStatus(control.state)
            if (control.state === 'ready' || control.state === 'disabled') {
              if (control.state !== 'ready' || typeof control.detail !== 'string') {
                setVideoStatusMessage(null)
              } else if (control.detail === 'portal-persistence-saved') {
                setVideoStatusMessage(
                  'El token del portal quedó guardado de forma segura; JRemote intentará restaurar el permiso en futuras conexiones.'
                )
              } else if (control.detail === 'portal-persistence-unsupported') {
                setVideoStatusMessage(
                  'El portal XDG no admite restaurar permisos persistentes; puede solicitar autorización en cada conexión.'
                )
              } else if (control.detail === 'portal-persistence-not-granted') {
                setVideoStatusMessage(
                  'El portal no emitió un token persistente. La próxima conexión podría requerir autorización local.'
                )
              } else if (control.detail === 'portal-persistence-storage-unavailable') {
                setVideoStatusMessage(
                  'No se pudo guardar el permiso del portal en el almacén seguro del usuario.'
                )
              }
            }
            if (control.state === 'disabled' || control.state === 'denied' || control.state === 'error') {
              pressedPointerButtonsRef.current.clear()
              pressedKeysRef.current.clear()
              if (pointerCursorRef.current) pointerCursorRef.current.style.display = 'none'
            }
            if (control.state === 'denied') {
              setVideoStatusMessage('El agente no autorizó el control remoto.')
            }
            if (control.state === 'error') {
              setVideoStatusMessage(
                typeof control.detail === 'string'
                  ? `Control remoto no disponible: ${control.detail}`
                  : 'Control remoto no disponible.'
              )
            }
          }
          return true
        }
        if (control.type === 'video-stats') {
          const diagnostics = parseCaptureDiagnostics(control.captureDiagnostics)
          if (diagnostics) setCaptureDiagnostics(diagnostics)
          const number = (value: unknown): number | null =>
            typeof value === 'number' && Number.isFinite(value) ? value : null
          setStreamMetrics((current) => ({
            ...current,
            captureFps: number(control.captureFps) ?? current.captureFps,
            targetFps: number(control.targetFps) ?? current.targetFps,
            encodedFps: number(control.encodedFps) ?? current.encodedFps,
            rtpSentFps: number(control.rtpSentFps) ?? current.rtpSentFps,
            encoder: typeof control.encoder === 'string' ? control.encoder : current.encoder,
            bitrateControl: typeof control.bitrateControl === 'string'
              ? control.bitrateControl
              : current.bitrateControl,
            cpuUsagePercent: number(control.processCpuPercent),
            gpuUsagePercent: number(control.gpuUsagePercent),
            captureWaitMs: number(control.frameWaitMsAvg) ?? current.captureWaitMs,
            encoderSubmitMs: number(control.encoderSubmitMsAvg) ?? current.encoderSubmitMs,
            encoderQueueMs: number(control.encoderQueueMsAvg) ?? current.encoderQueueMs,
            scaleMs: number(control.scaleMsAvg) ?? current.scaleMs,
            conversionMs: number(control.conversionMsAvg) ?? current.conversionMs,
            encodeMs: number(control.encodeMsAvg) ?? current.encodeMs,
            encoderPipelineMs: number(control.encoderPipelineMsAvg) ?? current.encoderPipelineMs,
            rtpWriteMs: number(control.rtpWriteMsAvg) ?? current.rtpWriteMs
          }))
          return true
        }
        if (
          control.type !== 'video-mode' ||
          (control.mode !== 'h264' && control.mode !== 'jpeg' && control.mode !== 'unavailable')
        ) return false

        const mode = control.mode
        const reason = typeof control.reason === 'string' ? control.reason : null
        const encoder = typeof control.encoder === 'string' ? control.encoder : '—'
        setVideoMode(mode)
        setVideoStatusMessage(
          mode === 'jpeg'
            ? `Modo de compatibilidad JPEG activo${reason ? `: ${reason}` : '.'}`
            : mode === 'unavailable'
              ? `H.264 no disponible${reason ? `: ${reason}` : '.'}`
              : null
        )
        setStreamMetrics((current) => ({
          ...current,
          codec: mode === 'h264' ? 'H.264 / RTP' : mode === 'jpeg' ? 'JPEG / DataChannel' : 'H.264 no disponible',
          encoder: mode === 'h264' ? encoder : mode === 'unavailable' ? '—' : current.encoder,
          bitrateControl: typeof control.bitrateControl === 'string'
            ? control.bitrateControl
            : current.bitrateControl
        }))
        if (mode === 'h264') {
          if (videoSettingsPendingRef.current) {
            videoReconfigurationReadyRef.current = true
            setIsVideoReconfiguring(true)
          }
          if (frameUrlRef.current) URL.revokeObjectURL(frameUrlRef.current)
          frameUrlRef.current = null
          setFrameUrl(null)
          setStreamError(null)
          console.info('[JRemote visor] flujo RTP de vídeo seleccionado', {
            sessionId: activeSessionId,
            encoder,
            profile: control.profile
          })
        } else {
          videoSettingsPendingRef.current = false
          videoReconfigurationReadyRef.current = false
          setIsVideoReconfiguring(false)
          setRemoteStream((current) => {
            const audioTracks = current?.getAudioTracks() ?? []
            return audioTracks.length > 0 ? new MediaStream(audioTracks) : null
          })
          setHasVideoFrame(false)
          setStreamError(mode === 'unavailable' ? reason ?? 'No se pudo inicializar H.264.' : null)
          console.warn(
            mode === 'jpeg'
              ? '[JRemote visor] se habilitó el transporte JPEG de compatibilidad'
              : '[JRemote visor] H.264 no está disponible; los controles siguen conectados',
            { sessionId: activeSessionId, reason }
          )
        }
        return true
      }
      channel.addEventListener('message', (event: MessageEvent<unknown>) => {
        if (!active) return
        if (typeof event.data === 'string') {
          try {
            const control = JSON.parse(event.data) as Record<string, unknown>
            if (handleAgentControl(control)) return
          } catch {
            console.warn('[JRemote visor] se ignoró un mensaje de control no válido')
          }
          return
        }
        if (event.data instanceof ArrayBuffer && event.data.byteLength > 0 && new Uint8Array(event.data)[0] === 0x7b) {
          try {
            const control = JSON.parse(new TextDecoder().decode(event.data)) as Record<string, unknown>
            if (handleAgentControl(control)) return
          } catch {
            // A JPEG chunk can begin with the same byte; it is validated as a frame below.
          }
        }
        if (!active || !(event.data instanceof ArrayBuffer) || event.data.byteLength < 9) return
        const view = new DataView(event.data)
        const frameId = view.getUint32(0)
        const chunkIndex = view.getUint16(4)
        const chunkCount = view.getUint16(6)
        const chunk = event.data.slice(8)
        if (
          chunkCount === 0 ||
          chunkIndex >= chunkCount ||
          chunk.byteLength > 16 * 1024 ||
          chunkCount > 256
        ) {
          console.error('[JRemote visor] fragmento de frame inválido', {
            sessionId: activeSessionId,
            frameId,
            chunkIndex,
            chunkCount,
            bytes: chunk.byteLength
          })
          setStreamError('El agente envió un fragmento de imagen no válido.')
          return
        }
        if (!frameAssembly || frameAssembly.id !== frameId || frameAssembly.chunks.length !== chunkCount) {
          if (frameAssembly && frameAssembly.received !== frameAssembly.chunks.length) {
            console.warn('[JRemote visor] frame anterior incompleto', {
              sessionId: activeSessionId,
              frameId: frameAssembly.id,
              receivedChunks: frameAssembly.received,
              expectedChunks: frameAssembly.chunks.length
            })
          }
          frameAssembly = {
            id: frameId,
            chunks: Array.from({ length: chunkCount }, () => null),
            received: 0,
            byteLength: 0
          }
        }
        if (frameAssembly.chunks[chunkIndex] !== null) return
        frameAssembly.chunks[chunkIndex] = chunk
        frameAssembly.received += 1
        frameAssembly.byteLength += chunk.byteLength
        receivedChunks += 1
        if (receivedChunks === 1 || receivedChunks % 500 === 0) {
          console.info('[JRemote visor] fragmento de frame recibido', {
            sessionId: activeSessionId,
            frameId,
            chunkIndex,
            chunkCount,
            totalChunksReceived: receivedChunks
          })
        }
        if (frameAssembly.byteLength > 4 * 1024 * 1024) {
          frameAssembly = null
          console.error('[JRemote visor] frame excede el límite', {
            sessionId: activeSessionId,
            frameId
          })
          setStreamError('La imagen recibida supera el tamaño máximo permitido.')
          return
        }
        if (frameAssembly.received !== chunkCount) return
        const completeFrame = frameAssembly.chunks.filter((part): part is ArrayBuffer => part !== null)
        const frameByteLength = frameAssembly.byteLength
        frameAssembly = null
        const url = URL.createObjectURL(new Blob(completeFrame, { type: 'image/jpeg' }))
        if (frameUrlRef.current) URL.revokeObjectURL(frameUrlRef.current)
        frameUrlRef.current = url
        setFrameUrl(url)
        setVideoMode((current) => current === 'waiting' ? 'jpeg' : current)
        setStreamError(null)
        completedFrames += 1
        if (completedFrames === 1 || completedFrames % 100 === 0) {
          console.info('[JRemote visor] frame completo recibido', {
            sessionId: activeSessionId,
            frameId,
            frames: completedFrames,
            bytes: frameByteLength
          })
        }
      })
    }

    const unsubscribe = transport.subscribe((message) => {
      if (!active) return
      if (message.type === 'error') {
        console.error('[JRemote visor] backend rechazó la señalización', {
          sessionId: activeSessionId,
          status: message.status,
          message: message.message
        })
        setStreamError(message.message)
        setConnectionState('failed')
        setSignalingState('failed')
        peer?.close()
        transport.close()
        return
      }
      if (message.type === 'peer-state') {
        if (message.state === 'connected') {
          console.info('[JRemote visor] backend confirmó conexión WebRTC', { sessionId: activeSessionId })
          setConnectionState('connected')
        }
        if (message.state === 'failed') {
          console.error('[JRemote visor] PeerConnection falló', {
            sessionId: activeSessionId,
            message: message.message
          })
          setConnectionState('failed')
          setSignalingState('failed')
          setStreamError(message.message ?? 'No se pudo establecer la conexión WebRTC.')
        }
        return
      }
      if (message.type === 'close') {
        const detail = message.message ?? (
          message.reason === 'agent-failure'
            ? 'El agente remoto informó un error y cerró la sesión.'
            : 'La sesión remota se cerró.'
        )
        console.error('[JRemote visor] backend cerró la sesión', {
          sessionId: activeSessionId,
          reason: message.reason,
          message: message.message
        })
        setStreamError(detail)
        setConnectionState('closed')
        setSignalingState('closed')
        peer?.close()
        transport.close()
        return
      }
      if (message.type !== 'ready' || started) return

      started = true
      console.info('[JRemote visor] agente emparejado; iniciando WebRTC', { sessionId: activeSessionId })
      setSignalingState('paired')
      peer = new WebRtcSession(
        activeSessionId,
        transport,
        {
          onStream: (stream) => {
            if (!active) return
            const audioTrack = stream.getAudioTracks()[0] ?? null
            console.info('[JRemote visor] pista remota recibida', {
              sessionId: activeSessionId,
              videoTracks: stream.getVideoTracks().length,
              audioTracks: stream.getAudioTracks().length
            })
            setRemoteStream(stream)
            setHasRemoteAudio(audioTrack !== null && audioTrack.readyState === 'live')
            if (audioTrack && audioTrackRef.current !== audioTrack) {
              audioTrackRef.current = audioTrack
              audioTrack.addEventListener('ended', () => {
                if (audioTrackRef.current === audioTrack) setHasRemoteAudio(false)
              }, { once: true })
            }
          },
          onDataChannel,
          onStateChange: (state) => {
            console.info('[JRemote visor] estado PeerConnection', { sessionId: activeSessionId, state })
            setConnectionState(state)
          },
          onError: (cause) => {
            if (active) {
              console.error('[JRemote visor] error interno de WebRTC', {
                sessionId: activeSessionId,
                error: cause.message
              })
              setStreamError(cause.message)
            }
          }
        },
        { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
      )
      peer.createDataChannel(screenChannelLabel)
      peer.createDataChannel(pointerChannelLabel, {
        ordered: false,
        maxRetransmits: 0
      })
      statsTimer = window.setInterval(() => {
        const currentPeer = peer
        if (!active || !currentPeer || statsInFlight) return
        statsInFlight = true
        void currentPeer.getStats()
          .then((report) => {
            if (!active) return
            const inbound = Array.from(report.values()).find(
              (stat): stat is RTCInboundRtpStreamStats =>
                stat.type === 'inbound-rtp' && 'kind' in stat && stat.kind === 'video'
            )
            const inboundAudio = Array.from(report.values()).find(
              (stat): stat is RTCInboundRtpStreamStats =>
                stat.type === 'inbound-rtp' && 'kind' in stat && stat.kind === 'audio'
            )
            const transportStats = Array.from(report.values()).find(
              (stat): stat is RTCTransportStats => stat.type === 'transport'
            )
            const candidatePair = transportStats?.selectedCandidatePairId
              ? report.get(transportStats.selectedCandidatePairId)
              : undefined
            const localCandidate = candidatePair?.type === 'candidate-pair'
              ? report.get(candidatePair.localCandidateId)
              : undefined
            const remoteCandidate = candidatePair?.type === 'candidate-pair'
              ? report.get(candidatePair.remoteCandidateId)
              : undefined
            const dataChannelStats = Array.from(report.values()).find(
              (stat) =>
                stat.type === 'data-channel' &&
                'label' in stat &&
                stat.label === screenChannelLabel
            )
            const dataChannelBytesReceived =
              dataChannelStats &&
              'bytesReceived' in dataChannelStats &&
              typeof dataChannelStats.bytesReceived === 'number'
                ? dataChannelStats.bytesReceived
                : undefined
            const codecStats = inbound?.codecId ? report.get(inbound.codecId) : undefined
            const activeCodec = codecStats?.type === 'codec' && 'mimeType' in codecStats
              ? String(codecStats.mimeType)
              : null
            const now = performance.now()
            const bytesReceived = inbound?.bytesReceived ?? dataChannelBytesReceived ?? 0
            const framesReceived = inbound?.framesReceived ?? 0
            const framesDecoded = inbound?.framesDecoded ?? 0
            const packetsLost = inbound?.packetsLost ?? 0
            const retransmittedPacketsReceived = inbound?.retransmittedPacketsReceived ?? 0
            const audioJitterBufferMs =
              inboundAudio &&
              'jitterBufferDelay' in inboundAudio &&
              typeof inboundAudio.jitterBufferDelay === 'number' &&
              'jitterBufferEmittedCount' in inboundAudio &&
              typeof inboundAudio.jitterBufferEmittedCount === 'number' &&
              inboundAudio.jitterBufferEmittedCount > 0
                ? inboundAudio.jitterBufferDelay / inboundAudio.jitterBufferEmittedCount * 1000
                : null
            const videoJitterMs = inbound && typeof inbound.jitter === 'number'
              ? inbound.jitter * 1000
              : null
            const videoJitterBufferMs =
              inbound &&
              'jitterBufferDelay' in inbound &&
              typeof inbound.jitterBufferDelay === 'number' &&
              'jitterBufferEmittedCount' in inbound &&
              typeof inbound.jitterBufferEmittedCount === 'number' &&
              inbound.jitterBufferEmittedCount > 0
                ? inbound.jitterBufferDelay / inbound.jitterBufferEmittedCount * 1000
                : null
            const decodeMs =
              inbound &&
              'totalDecodeTime' in inbound &&
              typeof inbound.totalDecodeTime === 'number' &&
              framesDecoded > 0
                ? inbound.totalDecodeTime / framesDecoded * 1000
                : null
            const decoderImplementation =
              inbound && 'decoderImplementation' in inbound
                ? inbound.decoderImplementation
                : undefined
            const renderedFrames =
              renderedFrameCountRef.current > 0
                ? renderedFrameCountRef.current
                : videoRef.current?.getVideoPlaybackQuality().totalVideoFrames ?? completedFrames
            const quality = videoRef.current?.getVideoPlaybackQuality()
            const previous = previousStats
            if (previous) {
              const seconds = Math.max((now - previous.timestamp) / 1000, 0.001)
              setStreamMetrics((current) => ({
                ...current,
                receivedFps: Math.max(0, (framesReceived - previous.framesReceived) / seconds),
                decodedFps: Math.max(0, (framesDecoded - previous.framesDecoded) / seconds),
                renderedFps: Math.max(0, (renderedFrames - previous.renderedFrames) / seconds),
                droppedFrames: quality?.droppedVideoFrames ?? 0,
                bitrateKbps: Math.max(0, (bytesReceived - previous.bytesReceived) * 8 / seconds / 1000),
                lostPacketsPerSecond: Math.max(0, (packetsLost - previous.packetsLost) / seconds),
                retransmittedPacketsPerSecond: Math.max(
                  0,
                  (retransmittedPacketsReceived - previous.retransmittedPacketsReceived) / seconds
                ),
                rttMs: candidatePair?.type === 'candidate-pair' && candidatePair.currentRoundTripTime !== undefined
                  ? candidatePair.currentRoundTripTime * 1000
                  : null,
                audioJitterBufferMs,
                videoJitterMs,
                videoJitterBufferMs,
                decodeMs,
                decoder: typeof decoderImplementation === 'string'
                  ? decoderImplementation
                  : current.decoder,
                candidateType: `${localCandidate?.type === 'local-candidate' ? localCandidate.candidateType : '—'} ↔ ${remoteCandidate?.type === 'remote-candidate' ? remoteCandidate.candidateType : '—'}`,
                codec: activeCodec ?? current.codec
              }))
            }
            previousStats = {
              timestamp: now,
              bytesReceived,
              framesReceived,
              framesDecoded,
              renderedFrames,
              packetsLost,
              retransmittedPacketsReceived
            }
          })
          .catch((cause: unknown) => {
            console.warn('[JRemote visor] no se pudieron consultar métricas WebRTC', {
              sessionId: activeSessionId,
              error: cause instanceof Error ? cause.message : String(cause)
            })
          })
          .finally(() => {
            statsInFlight = false
          })
      }, 1000)
      void peer.createOffer(transport).catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : 'No se pudo iniciar WebRTC.'
        if (active) {
          console.error('[JRemote visor] no se pudo crear/enviar la oferta', {
            sessionId: activeSessionId,
            error: message
          })
          setStreamError(message)
        }
      })
    })

    void transport.connect()
      .then(() => {
        if (active) {
          console.info('[JRemote visor] WebSocket de señalización conectado', { sessionId: activeSessionId })
          setSignalingState('connected')
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          console.error('[JRemote visor] no se pudo abrir WebSocket de señalización', {
            sessionId: activeSessionId,
            error: cause instanceof Error ? cause.message : String(cause)
          })
          setSignalingState('failed')
          setStreamError(cause instanceof Error ? cause.message : 'No se pudo conectar con señalización.')
        }
      })

    return () => {
      active = false
      unsubscribe()
      if (statsTimer !== null) window.clearInterval(statsTimer)
      if (pointerFrameRef.current !== null) window.cancelAnimationFrame(pointerFrameRef.current)
      if (wheelFrameRef.current !== null) window.cancelAnimationFrame(wheelFrameRef.current)
      if (wheelFinishTimerRef.current !== null) window.clearTimeout(wheelFinishTimerRef.current)
      wheelDeltaRef.current = { dx: 0, dy: 0 }
      dataChannelRef.current = null
      pointerChannelRef.current = null
      peer?.close()
      transport.close()
      if (frameUrlRef.current) {
        URL.revokeObjectURL(frameUrlRef.current)
        frameUrlRef.current = null
      }
    }
  }, [session?.id, session?.status, sessionId])

  useEffect(() => {
    const updateFullScreen = (): void => setFullScreen(document.fullscreenElement === stageRef.current)
    document.addEventListener('fullscreenchange', updateFullScreen)
    return () => document.removeEventListener('fullscreenchange', updateFullScreen)
  }, [])

  const toggleFullScreen = async (): Promise<void> => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await stageRef.current?.requestFullscreen()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo cambiar el modo de pantalla.', 'error')
    }
  }

  const changeVideoSettings = (height: VideoResolution, fps: VideoFps): void => {
    videoSettingsRef.current = { height, fps }
    updateVideoSettingsPreference(height, fps)
    const channel = dataChannelRef.current
    if (!channel || channel.readyState !== 'open') {
      toast('La configuración se aplicará cuando el canal de control esté listo.', 'info')
      return
    }
    try {
      videoSettingsPendingRef.current = true
      videoReconfigurationReadyRef.current = false
      setIsVideoReconfiguring(true)
      channel.send(JSON.stringify({ type: 'video-settings', height, fps }))
    } catch (cause) {
      videoSettingsPendingRef.current = false
      videoReconfigurationReadyRef.current = false
      setIsVideoReconfiguring(false)
      toast(cause instanceof Error ? cause.message : 'No se pudo cambiar la configuración de vídeo.', 'error')
    }
  }

  const toggleAudio = (): void => {
    const shouldEnable = !audioEnabled || audioPlaybackBlocked
    const video = videoRef.current
    setAudioEnabled(shouldEnable)
    setAudioPlaybackBlocked(false)
    if (!video) return
    video.muted = !shouldEnable
    if (shouldEnable) {
      void video.play().then(() => {
        setAudioPlaybackBlocked(false)
      }).catch((cause: unknown) => {
        console.warn('[JRemote visor] el navegador bloqueó la reproducción de audio', {
          error: cause instanceof Error ? cause.message : String(cause)
        })
        setAudioPlaybackBlocked(true)
      })
    }
  }

  const toggleRemoteInput = (): void => {
    if (!canControl) {
      toast(
        hasControlPermission
          ? 'El control remoto está disponible actualmente solo para agentes Linux.'
          : 'Tu permiso actual solo permite visualizar el equipo remoto.',
        'info'
      )
      return
    }
    if (videoMode !== 'h264') {
      toast('El control remoto requiere la transmisión H.264 activa.', 'info')
      return
    }
    if (remoteInputStatus === 'ready' || remoteInputStatus === 'requesting') {
      if (sendRemoteInput('disable')) {
        setRemoteInputStatus('disabled')
        pressedPointerButtonsRef.current.clear()
      }
      return
    }
    if (!sendRemoteInput('enable')) {
      toast('El canal WebRTC no está disponible para solicitar control.', 'error')
      return
    }
    setRemoteInputStatus('requesting')
    setVideoStatusMessage('Confirma el control del puntero y el teclado en el diálogo nativo de Ubuntu.')
  }

  const sendPointerMove = (event: React.PointerEvent<HTMLVideoElement>): void => {
    if (remoteInputStatus !== 'ready' || !canControl) return
    if (pointerEventWindowRef.current === 0) pointerEventWindowRef.current = performance.now()
    const position = normalizedPointerPosition(
      event.currentTarget,
      event.clientX,
      event.clientY,
      scale === 'original'
    )
    if (!position) return
    const content = videoContentRect(event.currentTarget, scale === 'original')
    if (content && pointerCursorRef.current) {
      const stageRect = stageRef.current?.getBoundingClientRect()
      if (stageRect) {
        pointerCursorRef.current.style.left = `${content.left - stageRect.left + position.x * content.width}px`
        pointerCursorRef.current.style.top = `${content.top - stageRect.top + position.y * content.height}px`
      }
      pointerCursorRef.current.style.display = 'block'
    }
    const sequence = ++pointerSequenceRef.current
    latestPointerRef.current = { position, sequence }
    pointerEventCountRef.current += 1
    if (pointerFrameRef.current !== null) return
    pointerFrameRef.current = window.requestAnimationFrame(() => {
      pointerFrameRef.current = null
      const latest = latestPointerRef.current
      const channel = pointerChannelRef.current
      if (!latest || !channel || channel.readyState !== 'open') return
      if (channel.bufferedAmount > 16 * 1024) {
        setPointerDiagnostics((current) => ({
          ...current,
          pendingBytes: channel.bufferedAmount,
          coalescedEvents: current.coalescedEvents + 1
        }))
        return
      }
      const now = Date.now()
      try {
        channel.send(JSON.stringify({
          type: 'remote-pointer',
          v: 1,
          seq: latest.sequence,
          x: latest.position.x,
          y: latest.position.y,
          sentAtMs: now
        }))
      } catch (cause) {
        console.warn('[JRemote visor] no se pudo enviar la posición predecida del puntero', {
          error: cause instanceof Error ? cause.message : String(cause)
        })
      }
      const elapsed = performance.now() - pointerEventWindowRef.current
      if (elapsed >= 1000) {
        setPointerDiagnostics((current) => ({
          ...current,
          eventFrequencyHz: pointerEventCountRef.current * 1000 / elapsed,
          pendingBytes: channel.bufferedAmount
        }))
        pointerEventCountRef.current = 0
        pointerEventWindowRef.current = performance.now()
      }
    })
  }

  const sendPointerButton = (
    event: React.PointerEvent<HTMLVideoElement>,
    pressed: boolean
  ): void => {
    if (remoteInputStatus !== 'ready' || !canControl || event.button < 0 || event.button > 2) return
    if (pressed) event.currentTarget.setPointerCapture(event.pointerId)
    if (sendRemoteInput('pointer-button', { button: event.button, pressed })) {
      if (pressed) pressedPointerButtonsRef.current.add(event.button)
      else pressedPointerButtonsRef.current.delete(event.button)
    }
    event.preventDefault()
  }

  const sendPointerScroll = (event: React.WheelEvent<HTMLVideoElement>): void => {
    if (remoteInputStatus !== 'ready' || !canControl) return
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? event.currentTarget.clientHeight
        : 1
    wheelDeltaRef.current.dx = Math.max(
      -1200,
      Math.min(1200, wheelDeltaRef.current.dx + event.deltaX * unit)
    )
    wheelDeltaRef.current.dy = Math.max(
      -1200,
      Math.min(1200, wheelDeltaRef.current.dy + event.deltaY * unit)
    )
    if (wheelFrameRef.current === null) {
      wheelFrameRef.current = window.requestAnimationFrame(() => {
        wheelFrameRef.current = null
        flushPointerScroll()
      })
    }
    if (wheelFinishTimerRef.current !== null) {
      window.clearTimeout(wheelFinishTimerRef.current)
    }
    wheelFinishTimerRef.current = window.setTimeout(() => {
      wheelFinishTimerRef.current = null
      if (wheelFrameRef.current !== null) {
        window.cancelAnimationFrame(wheelFrameRef.current)
        wheelFrameRef.current = null
      }
      flushPointerScroll(true)
    }, 80)
    event.preventDefault()
  }

  const flushPointerScroll = (finish = false): void => {
    const { dx, dy } = wheelDeltaRef.current
    wheelDeltaRef.current = { dx: 0, dy: 0 }
    if (dx !== 0 || dy !== 0) {
      sendRemoteInput('pointer-scroll', { dx, dy, finish: false })
    }
    if (finish) sendRemoteInput('pointer-scroll', { dx: 0, dy: 0, finish: true })
  }

  const sendKeyboardKey = (event: React.KeyboardEvent<HTMLVideoElement>, pressed: boolean): void => {
    if (remoteInputStatus !== 'ready' || !canControl) return
    event.preventDefault()
    if (pressed && event.repeat) return
    const protocol = remoteKeyboardProtocolRef.current
    let sent = false
    if (protocol === 'usb-hid-evdev') {
      const usage = keyboardHidUsage(event.code)
      if (usage === null) {
        console.warn('[JRemote visor] código físico de teclado no soportado', { code: event.code })
        return
      }
      sent = sendRemoteInput('keyboard-key-hid', { usage, pressed })
    } else {
      sent = sendRemoteInput('keyboard-key', { code: event.code, pressed })
    }
    if (sent) {
      if (pressed) pressedKeysRef.current.add(event.code)
      else pressedKeysRef.current.delete(event.code)
    }
  }

  const releasePointerButtons = (): void => {
    for (const button of pressedPointerButtonsRef.current) {
      sendRemoteInput('pointer-button', { button, pressed: false })
    }
    pressedPointerButtonsRef.current.clear()
  }

  const releaseRemoteKeys = (): void => {
    for (const code of pressedKeysRef.current) {
      sendRemoteInput('keyboard-key', { code, pressed: false })
    }
    pressedKeysRef.current.clear()
  }

  const enableJpegCompatibility = (): void => {
    const channel = dataChannelRef.current
    if (!channel || channel.readyState !== 'open') {
      toast('El canal de control no está disponible para habilitar compatibilidad JPEG.', 'error')
      return
    }
    try {
      channel.send(JSON.stringify({ type: 'video-transport', mode: 'jpeg' }))
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo habilitar la compatibilidad JPEG.', 'error')
    }
  }

  const pendingControl = (feature: string): void => toast(`${feature} aún no está disponible; el control de ratón está en su primera etapa.`, 'info')

  const endSession = async (): Promise<void> => {
    if (!session) {
      router.push('/')
      return
    }
    try {
      await connectionsService.end(session.id)
      router.push('/')
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo finalizar la sesión en el servidor.', 'error')
    }
  }

  return (
    <div className="session-page">
      <header className="session-header">
        <button className="session-back" onClick={() => router.push('/')}><Icon name="chevron" size={18} /><span>Volver</span></button>
        <div className="session-device">
          <span className="device-glyph session-glyph"><Icon name="monitor" size={17} /></span>
          <span className="session-device-copy"><strong>{session?.deviceName ?? `Dispositivo ${deviceId}`}</strong><small>ID {deviceId}</small></span>
        </div>
        <div className="session-metrics">
          <span title={captureStatusMessage ?? videoStatusMessage ?? streamError ?? undefined}><span className={`status-dot ${connectionState === 'connected' && (frameUrl || hasVideoFrame) ? 'success' : 'muted'}`} />{captureStatus === 'recovering' ? 'Recuperando pantalla' : captureStatus === 'unavailable' ? 'Captura no disponible' : hasVideoFrame ? 'Pantalla en vivo' : frameUrl ? 'Última imagen recibida' : 'Sin transmisión'}</span>
          <span title={captureDiagnostics ? `Nodo ${captureDiagnostics.nodeId ?? '—'} · frames ${captureDiagnostics.framesReceived} · errores de buffer ${captureDiagnostics.bufferErrors} · dequeue vacío ${captureDiagnostics.emptyDequeues} · último error ${captureDiagnostics.lastError ?? '—'} · recuperaciones ${captureDiagnostics.successfulRecoveries} · última recuperación ${captureDiagnostics.lastRecoveryMs === null ? '—' : `${captureDiagnostics.lastRecoveryMs} ms`} · sesión portal cerrada ${captureDiagnostics.portalSessionClosed === null ? 'desconocido' : captureDiagnostics.portalSessionClosed ? 'sí' : 'no'} · persistencia ${captureDiagnostics.portalPersistenceStatus ?? '—'} · bloqueada ${captureDiagnostics.screenLocked === null ? 'desconocido' : captureDiagnostics.screenLocked ? 'sí' : 'no'} · Mutter PowerSaveMode ${captureDiagnostics.displayPowerSaveMode ?? '—'} · suspendido ${captureDiagnostics.systemSuspended === null ? 'desconocido' : captureDiagnostics.systemSuspended ? 'sí' : 'no'} · sesión activa ${captureDiagnostics.loginSessionActive === null ? 'desconocido' : captureDiagnostics.loginSessionActive ? 'sí' : 'no'}` : 'Diagnósticos de captura aún no disponibles'}>PipeWire {captureDiagnostics?.streamState ?? '—'} · {captureDiagnostics?.framesPerSecond.toFixed(1) ?? '0.0'} FPS · último frame {captureDiagnostics?.lastFrameAgeMs === null || captureDiagnostics?.lastFrameAgeMs === undefined ? '—' : `${captureDiagnostics.lastFrameAgeMs} ms`}</span>
          <span title={videoStatusMessage ?? undefined}>{streamMetrics.codec}</span>
          <span>RTT {streamMetrics.rttMs === null ? '—' : `${Math.round(streamMetrics.rttMs)} ms`}</span>
          {remoteInputStatus === 'ready' && <span title={`Puntero: ${pointerDiagnostics.eventFrequencyHz.toFixed(0)} eventos/s · pendientes ${pointerDiagnostics.pendingBytes} bytes · confirmación ${pointerDiagnostics.confirmationMs === null ? '—' : `${pointerDiagnostics.confirmationMs.toFixed(1)} ms`} · aplicación ${pointerDiagnostics.applyMs === null ? '—' : `${pointerDiagnostics.applyMs.toFixed(1)} ms`} · obsoletos/coalescidos ${pointerDiagnostics.coalescedEvents}`}>Puntero {pointerDiagnostics.eventFrequencyHz.toFixed(0)} Hz · ACK {pointerDiagnostics.confirmationMs === null ? '—' : `${pointerDiagnostics.confirmationMs.toFixed(0)} ms`}</span>}
          {hasRemoteAudio && <span title="Promedio de permanencia de los paquetes en el buffer de jitter del receptor; no representa la latencia total de extremo a extremo.">Buffer audio {streamMetrics.audioJitterBufferMs === null ? '—' : `${streamMetrics.audioJitterBufferMs.toFixed(0)} ms`}</span>}
          <span title={`FPS objetivo ${streamMetrics.targetFps.toFixed(1)}. Etapas (ms): espera de captura ${streamMetrics.captureWaitMs.toFixed(1)} · push ${streamMetrics.encoderSubmitMs.toFixed(1)} · cola encoder ${streamMetrics.encoderQueueMs.toFixed(1)} · escalado ${streamMetrics.scaleMs.toFixed(1)} · conversión de píxeles ${streamMetrics.conversionMs.toFixed(1)} · H.264 ${streamMetrics.encodeMs.toFixed(1)} · pipeline encoder total ${streamMetrics.encoderPipelineMs.toFixed(1)} · escritura RTP ${streamMetrics.rtpWriteMs.toFixed(1)}. La espera de captura no es latencia de extremo a extremo. FPS capturados/codificados/enviados/recibidos/decodificados/renderizados ${streamMetrics.captureFps.toFixed(1)}/${streamMetrics.encodedFps.toFixed(1)}/${streamMetrics.rtpSentFps.toFixed(1)}/${streamMetrics.receivedFps.toFixed(1)}/${streamMetrics.decodedFps.toFixed(1)}/${streamMetrics.renderedFps.toFixed(1)}; descartados ${streamMetrics.droppedFrames}. Decodificador ${streamMetrics.decoder}; promedio por frame ${streamMetrics.decodeMs === null ? '—' : `${streamMetrics.decodeMs.toFixed(1)} ms`}`}>Cap/enc/rx/render {streamMetrics.captureFps.toFixed(0)}/{streamMetrics.encodedFps.toFixed(0)}/{streamMetrics.receivedFps.toFixed(0)}/{streamMetrics.renderedFps.toFixed(0)} FPS</span>
          <span title="Jitter estimado de llegada WebRTC y permanencia media en el buffer de jitter del vídeo; ninguno de estos valores es latencia total.">Vídeo jitter/buffer {streamMetrics.videoJitterMs === null ? '—' : `${streamMetrics.videoJitterMs.toFixed(1)} ms`}/{streamMetrics.videoJitterBufferMs === null ? '—' : `${streamMetrics.videoJitterBufferMs.toFixed(1)} ms`}</span>
          <span title={`Bitrate ${streamMetrics.bitrateKbps.toFixed(0)} kbps`}>{streamMetrics.bitrateKbps.toFixed(0)} kbps</span>
          <span title={`Paquetes perdidos ${streamMetrics.lostPacketsPerSecond.toFixed(1)}/s · retransmitidos ${streamMetrics.retransmittedPacketsPerSecond.toFixed(1)}/s`}>Pérdida {streamMetrics.lostPacketsPerSecond.toFixed(1)}/s</span>
          <span title="Tipos de candidatos ICE local y remoto">{streamMetrics.candidateType}</span>
          <span title={`Control de tasa: ${streamMetrics.bitrateControl}. Uso de CPU del agente: ${streamMetrics.cpuUsagePercent === null ? 'no disponible' : `${streamMetrics.cpuUsagePercent.toFixed(1)}%`}; GPU: ${streamMetrics.gpuUsagePercent === null ? 'no disponible' : `${streamMetrics.gpuUsagePercent.toFixed(1)}%`}`}>{streamMetrics.encoder} · {streamMetrics.bitrateControl} · CPU {streamMetrics.cpuUsagePercent === null ? '—' : `${streamMetrics.cpuUsagePercent.toFixed(0)}%`} · GPU {streamMetrics.gpuUsagePercent === null ? '—' : `${streamMetrics.gpuUsagePercent.toFixed(0)}%`}</span>
        </div>
        <button className="icon-button" title="Pantalla completa" aria-label="Pantalla completa" onClick={() => void toggleFullScreen()}><Icon name="maximize" size={17} /></button>
        <button className="button button-danger" onClick={() => void endSession()}>Finalizar sesión</button>
      </header>
      <div className="session-workspace">
        <div className="session-stage" ref={stageRef}>
          {captureStatus !== 'ready' && captureStatusMessage && (
            <div className="capture-recovery-notice" role="status">{captureStatusMessage}</div>
          )}
          {remoteStream && (videoMode === 'h264' || hasRemoteAudio) && <video
            ref={videoRef}
            className={`remote-video ${remoteInputStatus === 'ready' ? 'predictive-control' : ''} ${scale === 'original' && videoMode === 'h264' ? 'original-scale' : ''} ${videoMode !== 'h264' ? 'audio-only' : ''}`}
            autoPlay
            muted={!audioEnabled}
            playsInline
            tabIndex={canControl && videoMode === 'h264' ? 0 : -1}
            aria-label="Pantalla remota. Usa el puntero cuando el control esté autorizado."
            onPointerMove={sendPointerMove}
            onPointerDown={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              sendPointerButton(event, true)
            }}
            onPointerUp={(event) => sendPointerButton(event, false)}
            onPointerCancel={releasePointerButtons}
            onLostPointerCapture={releasePointerButtons}
            onWheel={sendPointerScroll}
            onKeyDown={(event) => sendKeyboardKey(event, true)}
            onKeyUp={(event) => sendKeyboardKey(event, false)}
            onBlur={releaseRemoteKeys}
            onContextMenu={(event) => {
              if (remoteInputStatus === 'ready') event.preventDefault()
            }}
            onLoadedData={markVideoFramePresented}
          />}
          {remoteInputStatus === 'ready' && <div
            ref={pointerCursorRef}
            className="predictive-cursor"
            aria-hidden="true"
            title={`${pointerDiagnostics.confirmationMs === null ? 'Cursor local predictivo' : `Confirmación ${pointerDiagnostics.confirmationMs.toFixed(0)} ms`}`}
          >
            <span>Tú</span>
          </div>}
          {frameUrl && <Image src={frameUrl} fill unoptimized sizes="100vw" className={`remote-video ${scale === 'original' ? 'original-scale' : ''}`} alt="Escritorio remoto" />}
          {((isVideoReconfiguring && !streamError) || (!frameUrl && !hasVideoFrame)) && (
            <div className={`stream-empty ${isVideoReconfiguring && !streamError ? 'stream-reconfiguring' : ''}`} role={isVideoReconfiguring && !streamError ? 'status' : undefined}>
              {isVideoReconfiguring && !streamError ? (
                <>
                  <span className="eyebrow">AJUSTANDO VÍDEO</span>
                  <h2>Aplicando {selectedResolution}p · {selectedFps} FPS</h2>
                  <p>Esperando el primer frame con la nueva configuración.</p>
                  <span className="spinner" aria-label="Cargando vídeo" />
                </>
              ) : (
                <>
              <div className="stream-illustration"><div className="stream-screen"><Icon name="monitor" size={31} /></div><span className="stream-orbit orbit-one" /><span className="stream-orbit orbit-two" /></div>
              {session && (session.status === 'failed' || session.status === 'disconnected') ? (
                <><span className="eyebrow">SESIÓN FINALIZADA</span><h2>Esta sesión ya no está activa</h2><p>Vuelve a Dispositivos e inicia una sesión nueva para solicitar al agente otra conexión.</p><button className="button button-secondary" onClick={() => router.push('/devices')}>Ir a dispositivos</button></>
              ) : sessionIdMismatch ? (
                <><span className="eyebrow">SESIÓN NO COINCIDENTE</span><h2>Se detuvo el inicio de WebRTC</h2><p>El identificador de sesión de la ruta no coincide con el que devolvió el backend.</p></>
              ) : streamError ? (
                <><span className="eyebrow">{videoMode === 'unavailable' ? 'H.264 NO DISPONIBLE' : 'CONEXIÓN NO DISPONIBLE'}</span><h2>{videoMode === 'unavailable' ? 'El canal de control permanece conectado' : 'No se pudo recibir la pantalla'}</h2><p>{streamError}</p>{videoMode === 'unavailable' ? <button className="button button-secondary" onClick={enableJpegCompatibility}>Usar JPEG de compatibilidad</button> : <button className="button button-secondary" onClick={reload}><Icon name="refresh" size={15} /> Reintentar</button>}</>
              ) : loading ? (
                <><span className="eyebrow">SEÑALIZACIÓN</span><h2>Verificando sesión…</h2><span className="spinner" /></>
              ) : error ? (
                <><span className="eyebrow">SESIÓN NO DISPONIBLE</span><h2>No hay transmisión remota</h2><p>{error}</p><button className="button button-secondary" onClick={reload}><Icon name="refresh" size={15} /> Reintentar</button></>
              ) : !backendCapabilities.remoteSessions ? (
                <><span className="eyebrow">INTEGRACIÓN PENDIENTE</span><h2>Sesiones remotas aún no disponibles</h2><p>El backend actual sólo implementa autenticación. No hay endpoints de sesión ni señalización WebRTC conectados.</p></>
              ) : session ? (
                <><span className="eyebrow">{connectionState === 'failed' ? 'CONEXIÓN FALLIDA' : 'WEBRTC DIRECTO'}</span><h2>{connectionState === 'failed' ? 'No se pudo conectar' : signalingState === 'connected' ? 'Agente remoto no conectado' : 'Esperando al agente remoto'}</h2><p>{connectionState === 'failed' ? 'Comprueba que el agente esté ejecutándose y que exista conectividad entre los equipos.' : signalingState === 'connected' ? 'El visor ya se conectó al backend, pero aún no llega el agente. Ejecuta la versión actualizada del agente y revisa sus mensajes al pulsar Conectar.' : signalingState === 'paired' ? 'El agente ya respondió; negociando la conexión WebRTC directa.' : 'Conectando con el canal de señalización y esperando al agente remoto.'}</p><span className="stream-state"><span className={`status-dot ${connectionState === 'connected' ? 'success' : 'muted'}`} /> {connectionState === 'connected' ? 'Canal conectado, esperando imagen' : signalingState === 'connected' ? 'Backend listo; falta el agente' : signalingState === 'paired' ? 'Agente conectado; negociando WebRTC' : 'Conectando'}</span></>
              ) : (
                <EmptyState icon="globe" title="Sin sesión" description="No se ha iniciado ninguna sesión remota." action={<button className="button button-secondary" onClick={() => router.push('/')}>Volver al inicio</button>} />
              )}
                </>
              )}
            </div>
          )}
          {fullScreen && <button className="fullscreen-exit" onClick={() => void toggleFullScreen()}>Salir de pantalla completa <Icon name="close" size={15} /></button>}
        </div>
      </div>
      <footer className="session-toolbar">
        <div className="toolbar-group">
          <button className="toolbar-control" onClick={() => void toggleFullScreen()}><Icon name="maximize" size={17} /><span>Pantalla completa</span></button>
          <button className={`toolbar-control ${scale === 'original' ? 'active' : ''}`} onClick={() => setScale(scale === 'fit' ? 'original' : 'fit')}><Icon name="monitor" size={17} /><span>{scale === 'fit' ? 'Ajustar' : 'Escala original'}</span></button>
          <button
            className={`toolbar-control ${remoteInputStatus === 'ready' ? 'active' : ''}`}
            onClick={toggleRemoteInput}
            disabled={!canControl || videoMode !== 'h264' || signalingState === 'failed' || signalingState === 'closed'}
            aria-label={remoteInputStatus === 'ready' ? 'Desactivar control remoto' : 'Solicitar control remoto'}
            title={!hasControlPermission
              ? 'Tu permiso solo permite ver'
              : !canControl
                ? 'Control remoto disponible solo en agentes Linux'
                : videoMode !== 'h264'
                  ? 'Requiere vídeo H.264 activo'
                  : undefined}
          >
            <Icon name="monitor" size={17} />
            <span>
              {remoteInputStatus === 'ready'
                ? 'Control activo'
                : remoteInputStatus === 'requesting'
                  ? 'Autorizando…'
                  : remoteInputStatus === 'denied'
                    ? 'Control rechazado'
                    : remoteInputStatus === 'error'
                      ? 'Control no disponible'
                      : canControl
                        ? 'Control remoto'
                        : hasControlPermission
                          ? 'No compatible'
                          : 'Solo visualización'}
            </span>
          </button>
          <button
            className={`toolbar-control ${audioEnabled && !audioPlaybackBlocked ? 'active' : ''}`}
            onClick={toggleAudio}
            disabled={!hasRemoteAudio}
            aria-label={audioEnabled && !audioPlaybackBlocked ? 'Desactivar audio remoto' : 'Activar audio remoto'}
            title={!hasRemoteAudio ? 'Esperando pista de audio remota' : audioPlaybackBlocked ? 'Reintentar reproducción de audio' : undefined}
          >
            <Icon name={audioEnabled && !audioPlaybackBlocked ? 'volume' : 'volumeOff'} size={17} />
            <span>{!hasRemoteAudio ? 'Sin audio' : audioPlaybackBlocked ? 'Reintentar audio' : audioEnabled ? 'Silenciar' : 'Activar audio'}</span>
          </button>
          {hasRemoteAudio && <label className="toolbar-control toolbar-volume">
            <Icon name="volume" size={16} />
            <input
              aria-label="Volumen del audio remoto"
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={audioVolume}
              onChange={(event) => setAudioVolume(Number(event.currentTarget.value))}
            />
          </label>}
        </div>
        <div className="toolbar-group toolbar-center">
          <label className="toolbar-control toolbar-quality">
            <Icon name="monitor" size={17} />
            <span>Resolución</span>
            <select
              aria-label="Resolución del vídeo remoto"
              className="toolbar-select"
              value={selectedResolution}
              onChange={(event) => {
                const resolution = parseVideoResolution(event.currentTarget.value)
                if (resolution) changeVideoSettings(resolution, selectedFps)
              }}
            >
              <option value={360}>360p</option>
              <option value={480}>480p</option>
              <option value={720}>720p</option>
              <option value={900}>900p</option>
              <option value={1080}>1080p</option>
            </select>
          </label>
          <label className="toolbar-control toolbar-quality">
            <span>FPS</span>
            <select
              aria-label="Frecuencia de vídeo"
              className="toolbar-select"
              value={selectedFps}
              onChange={(event) => {
                const fps = parseVideoFps(event.currentTarget.value)
                if (fps) changeVideoSettings(selectedResolution, fps)
              }}
            >
              <option value={15}>15 FPS</option>
              <option value={24}>24 FPS</option>
              <option value={30}>30 FPS</option>
              <option value={45}>45 FPS</option>
              <option value={60}>60 FPS</option>
            </select>
          </label>
          <button
            className="toolbar-control"
            onClick={() => videoRef.current?.focus({ preventScroll: true })}
            disabled={!canControl || remoteInputStatus !== 'ready'}
            title={!canControl ? 'Tu permiso solo permite ver' : remoteInputStatus !== 'ready' ? 'Activa primero el control remoto' : 'Haz clic en el visor para enviar teclado'}
          >
            <Icon name="keyboard" size={17} /><span>Teclas</span>
          </button>
          <button className="toolbar-control" onClick={() => pendingControl('Portapapeles')}><Icon name="clipboard" size={17} /><span>Portapapeles</span></button>
          <button className="toolbar-control" onClick={() => pendingControl('Transferencia de archivos')}><Icon name="transfer" size={17} /><span>Archivos</span></button>
        </div>
        <button className="toolbar-control" onClick={() => pendingControl('Configuración de sesión')}><Icon name="settings" size={17} /><span>Sesión</span></button>
      </footer>
    </div>
  )
}
