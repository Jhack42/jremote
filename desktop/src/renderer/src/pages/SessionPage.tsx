import { useEffect, useRef, useState } from 'react'
import type { RemoteSession } from '../types'
import { getRemotePointerPosition, useRemoteConnection } from '../services/useRemoteConnection'
import type { AgentProgressEvent, RemoteCursorMode } from '../services/useRemoteConnection'
import { Icon } from '../components/Icon'

type ConnectionStepStatus = 'done' | 'active' | 'pending' | 'warning' | 'error'

function progressStageLabel(stage: string): string {
  const labels: Record<string, string> = {
    'agent-session': 'Sesión del agente',
    'agent-environment': 'Entorno del agente',
    'agent-pairing': 'Emparejamiento del agente',
    'backend-signaling': 'Señalización del backend',
    'webrtc-offer': 'Oferta WebRTC',
    'webrtc-answer': 'Respuesta WebRTC',
    'webrtc-peer': 'Conexión WebRTC',
    'webrtc-peer-state': 'Estado WebRTC',
    'ice-connectivity': 'Conectividad ICE',
    'screen-data-channel': 'Canal de datos',
    'capture-manager': 'Administrador de captura',
    'capture-provider': 'Proveedor de captura',
    'capture-start': 'Inicio de captura',
    'screen-capture': 'Captura de pantalla',
    'first-frame-sent': 'Primer frame enviado',
    'capture-recovery': 'Recuperación de captura',
    'video-encoder': 'Codificador de vídeo',
    'video-transport': 'Transporte de vídeo',
    'remote-input': 'Control remoto',
    'remote-pointer': 'Cursor remoto'
  }
  return labels[stage] ?? stage.replaceAll('-', ' ')
}

function progressDetailString(event: AgentProgressEvent | undefined, key: string): string | null {
  const value = event?.details[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function captureBooleanLabel(value: boolean | null | undefined): string {
  return value === true ? 'Sí' : value === false ? 'No' : 'Desconocido'
}

interface SessionPageProps {
  session: RemoteSession
  confirmDisconnect: boolean
  onDisconnect: () => void
  onError: (message: string) => void
  onPending: (feature: string) => void
}

export function SessionPage({
  session,
  confirmDisconnect,
  onDisconnect,
  onError,
  onPending
}: SessionPageProps): React.JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const frameImageRef = useRef<HTMLImageElement>(null)
  const activityButtonRef = useRef<HTMLButtonElement>(null)
  const activityCloseButtonRef = useRef<HTMLButtonElement>(null)
  const activityPanelRef = useRef<HTMLElement>(null)
  const activityWasOpenRef = useRef(false)
  const pressedButtons = useRef(new Set<number>())
  const pressedKeys = useRef(new Set<string>())
  const [scale, setScale] = useState<'fit' | 'original'>('fit')
  const [fullscreen, setFullscreen] = useState(false)
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)
  const [reportCopied, setReportCopied] = useState(false)
  const [audioEnabled, setAudioEnabled] = useState(false)
  const [audioVolume, setAudioVolume] = useState(1)
  const [hasRemoteAudio, setHasRemoteAudio] = useState(false)
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false)
  const [frameDimensions, setFrameDimensions] = useState({ width: 0, height: 0 })
  const [stageDimensions, setStageDimensions] = useState({ width: 0, height: 0 })
  const [remoteCursorMode, setRemoteCursorMode] = useState<RemoteCursorMode>('smooth')
  const remote = useRemoteConnection(session, onError)
  const markVideoFramePresented = remote.markVideoFramePresented
  const isWindowsAgent = session.device.operatingSystem === 'Windows'
  const cursorModeLabel = remoteCursorMode === 'native' ? 'nativo' : 'fluido'

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setStageDimensions({
        width: entry.contentRect.width,
        height: entry.contentRect.height
      })
    })
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const stream = remote.stream
    const updateAudioAvailability = (): void => {
      const tracks = stream?.getAudioTracks() ?? []
      setHasRemoteAudio(tracks.some((track) => track.readyState === 'live'))
    }
    updateAudioAvailability()
    stream?.addEventListener('addtrack', updateAudioAvailability)
    stream?.addEventListener('removetrack', updateAudioAvailability)
    const tracks = stream?.getAudioTracks() ?? []
    tracks.forEach((track) => track.addEventListener('ended', updateAudioAvailability))
    return () => {
      stream?.removeEventListener('addtrack', updateAudioAvailability)
      stream?.removeEventListener('removetrack', updateAudioAvailability)
      tracks.forEach((track) => track.removeEventListener('ended', updateAudioAvailability))
    }
  }, [remote.stream])

  useEffect(() => {
    const syncFullscreen = (): void => {
      setFullscreen(document.fullscreenElement === stageRef.current)
    }
    document.addEventListener('fullscreenchange', syncFullscreen)
    return () => document.removeEventListener('fullscreenchange', syncFullscreen)
  }, [])

  useEffect(() => {
    if (!activityOpen) {
      if (activityWasOpenRef.current) activityButtonRef.current?.focus()
      activityWasOpenRef.current = false
      return
    }

    activityWasOpenRef.current = true
    activityCloseButtonRef.current?.focus()
    const handlePanelKeys = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setActivityOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const focusable = activityPanelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
      if (!focusable?.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', handlePanelKeys)
    return () => window.removeEventListener('keydown', handlePanelKeys)
  }, [activityOpen])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.srcObject = remote.stream
    if (remote.stream) {
      void video.play().catch((error: unknown) => {
        onError(
          error instanceof Error ? error.message : 'No se pudo reproducir la transmisión remota.'
        )
      })
    }
    return () => {
      video.srcObject = null
    }
  }, [remote.stream, onError])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !remote.stream || typeof video.requestVideoFrameCallback !== 'function') {
      return
    }

    let active = true
    let callbackId = 0
    const onVideoFrame: VideoFrameRequestCallback = () => {
      if (!active) return
      markVideoFramePresented()
      callbackId = video.requestVideoFrameCallback(onVideoFrame)
    }
    callbackId = video.requestVideoFrameCallback(onVideoFrame)

    return () => {
      active = false
      video.cancelVideoFrameCallback(callbackId)
    }
  }, [remote.stream, markVideoFramePresented])

  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = audioVolume
  }, [audioVolume])

  const toggleAudio = async (): Promise<void> => {
    const video = videoRef.current
    if (!video || !hasRemoteAudio) return
    if (audioEnabled) {
      setAudioEnabled(false)
      return
    }
    try {
      video.muted = false
      video.volume = audioVolume
      await video.play()
      setAudioEnabled(true)
      setAudioPlaybackBlocked(false)
    } catch (error) {
      video.muted = true
      setAudioPlaybackBlocked(true)
      onError(error instanceof Error ? error.message : 'No se pudo reproducir el audio remoto.')
    }
  }

  const toggleFullscreen = async (): Promise<void> => {
    try {
      if (!document.fullscreenElement) {
        await stageRef.current?.requestFullscreen()
        setFullscreen(true)
      } else {
        await document.exitFullscreen()
        setFullscreen(false)
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : 'No se pudo cambiar el modo de pantalla.')
    }
  }

  const requestDisconnect = (): void => {
    if (confirmDisconnect) setShowDisconnectConfirm(true)
    else onDisconnect()
  }

  const onPointerMove = (event: React.PointerEvent<HTMLVideoElement>): void => {
    if (remote.inputStatus !== 'ready') return
    const frame = frameImageRef.current
    const position = getRemotePointerPosition(event.currentTarget, event.clientX, event.clientY, {
      width: frame?.naturalWidth || frameDimensions.width,
      height: frame?.naturalHeight || frameDimensions.height
    })
    if (position) remote.sendPointerMove(position.x, position.y)
  }

  const updateFrameDimensions = (width: number, height: number): void => {
    if (!width || !height) return
    setFrameDimensions((current) =>
      current.width === width && current.height === height ? current : { width, height }
    )
  }

  const onPointerDown = (event: React.PointerEvent<HTMLVideoElement>): void => {
    if (remote.inputStatus !== 'ready' || event.button < 0 || event.button > 2) return
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    if (remote.sendPointerButton(event.button, true)) pressedButtons.current.add(event.button)
    event.preventDefault()
  }

  const onPointerUp = (event: React.PointerEvent<HTMLVideoElement>): void => {
    if (pressedButtons.current.delete(event.button)) {
      remote.sendPointerButton(event.button, false)
    }
  }

  const onWheel = (event: React.WheelEvent<HTMLVideoElement>): void => {
    if (remote.inputStatus !== 'ready') return
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? event.currentTarget.clientHeight
          : 1
    const dx = Math.max(-1200, Math.min(1200, event.deltaX * unit))
    const dy = Math.max(-1200, Math.min(1200, event.deltaY * unit))
    remote.sendPointerScroll(dx, dy, true)
    event.preventDefault()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLVideoElement>): void => {
    if (remote.inputStatus !== 'ready' || event.repeat) return
    event.preventDefault()
    if (remote.sendKey(event.code, true)) pressedKeys.current.add(event.code)
  }

  const onKeyUp = (event: React.KeyboardEvent<HTMLVideoElement>): void => {
    if (pressedKeys.current.delete(event.code)) {
      event.preventDefault()
      remote.sendKey(event.code, false)
    }
  }

  const releaseInput = (): void => {
    for (const button of pressedButtons.current) remote.sendPointerButton(button, false)
    for (const code of pressedKeys.current) remote.sendKey(code, false)
    pressedButtons.current.clear()
    pressedKeys.current.clear()
  }

  const stateLabel =
    remote.state === 'connected'
      ? 'Conectado'
      : remote.state === 'failed'
        ? 'Conexión fallida'
        : remote.state === 'closed'
          ? 'Sesión cerrada'
          : 'Conectando…'
  const signalingStatus =
    remote.signalingState === 'connected'
      ? 'Conectada'
      : remote.signalingState === 'failed'
        ? 'Fallida'
        : 'Conectando'
  const peerStatus =
    remote.peerState === 'connected'
      ? 'Conectado'
      : remote.peerState === 'failed' || remote.peerState === 'closed'
        ? 'Fallido'
        : 'Negociando'
  const channelStatus =
    remote.screenChannelState === 'open'
      ? 'Abierto'
      : remote.screenChannelState === 'closed'
        ? 'Cerrado'
        : 'Esperando'
  const latestAgentEnvironment = [...remote.agentProgressEvents]
    .reverse()
    .find((event) => event.stage === 'agent-environment')
  const latestCaptureProvider = [...remote.agentProgressEvents]
    .reverse()
    .find((event) => event.stage === 'capture-provider')
  const agentOsLabel = [
    progressDetailString(latestAgentEnvironment, 'osName') ??
      progressDetailString(latestAgentEnvironment, 'operatingSystem'),
    progressDetailString(latestAgentEnvironment, 'osVersion')
  ]
    .filter((value): value is string => Boolean(value))
    .join(' ')
  const captureProvider =
    progressDetailString(latestCaptureProvider, 'captureProviderLabel') ??
    progressDetailString(latestCaptureProvider, 'captureProvider')
  const isLanConnection = Boolean(session.lanConnection)
  const connectionSteps: {
    label: string
    detail: string
    status: ConnectionStepStatus
  }[] = [
    {
      label: isLanConnection ? 'Solicitud LAN aprobada' : 'Sesión remota validada',
      detail: isLanConnection
        ? 'El anfitrión aprobó la conexión directa en la red local.'
        : `Sesión ${session.id} confirmada por el backend.`,
      status: 'done'
    },
    {
      label: isLanConnection ? 'Señalización LAN' : 'Señalización con el backend',
      detail:
        remote.signalingState === 'connected'
          ? isLanConnection
            ? 'El canal WebSocket directo está conectado.'
            : 'El canal de señalización está conectado.'
          : remote.signalingState === 'failed'
            ? isLanConnection
              ? `No se pudo mantener el WebSocket directo con ${session.lanConnection?.ipAddress}:48764.`
              : 'No se pudo establecer la señalización.'
            : isLanConnection
              ? `Conectando directamente con ${session.lanConnection?.ipAddress}:48764.`
              : 'Conectando el visor con el backend.',
      status:
        remote.signalingState === 'connected'
          ? 'done'
          : remote.signalingState === 'failed'
            ? 'error'
            : 'active'
    },
    {
      label: 'Agente remoto encontrado',
      detail: remote.agentPaired
        ? isLanConnection
          ? 'El anfitrión aceptó la sesión y respondió.'
          : 'El agente respondió a esta sesión.'
        : remote.signalingState === 'connected'
          ? isLanConnection
            ? 'Esperando respuesta del agente anfitrión.'
            : 'Backend listo; esperando respuesta del agente.'
          : 'Se confirmará cuando el agente responda.',
      status: remote.agentPaired
        ? 'done'
        : remote.signalingState === 'failed'
          ? 'error'
          : remote.signalingState === 'connected'
            ? 'active'
            : 'pending'
    },
    {
      label: 'Conexión WebRTC',
      detail:
        remote.peerState === 'connected'
          ? 'PeerConnection conectada.'
          : remote.peerState === 'failed'
            ? 'WebRTC informó un error de conexión.'
            : remote.agentPaired
              ? 'Negociando la conexión directa con el agente.'
              : 'Pendiente de que el agente se conecte.',
      status:
        remote.peerState === 'connected'
          ? 'done'
          : remote.peerState === 'failed'
            ? 'error'
            : remote.agentPaired
              ? 'active'
              : 'pending'
    },
    {
      label: 'Canal de datos',
      detail:
        remote.screenChannelState === 'open'
          ? 'Canal de vídeo y control abierto.'
          : remote.screenChannelState === 'closed'
            ? 'El canal de datos se cerró.'
            : 'Esperando que WebRTC abra el canal.',
      status:
        remote.screenChannelState === 'open'
          ? 'done'
          : remote.screenChannelState === 'closed'
            ? 'error'
            : remote.peerState === 'connected'
              ? 'active'
              : 'pending'
    },
    {
      label: 'Control remoto y puntero',
      detail: !remote.canControl
        ? 'El permiso de esta sesión no habilita control remoto.'
        : remote.inputStatus === 'ready'
          ? remote.pointerDiagnostics.appliedX !== null &&
            remote.pointerDiagnostics.appliedY !== null
            ? `Control activo${isWindowsAgent ? ` en modo de cursor ${cursorModeLabel}` : ''}; el agente confirmó el puntero ${remote.pointerDiagnostics.appliedX.toFixed(3)}, ${remote.pointerDiagnostics.appliedY.toFixed(3)} por ${remote.pointerDiagnostics.inputMethod ?? 'la API del sistema'}.`
            : `Control activo${isWindowsAgent ? ` en modo de cursor ${cursorModeLabel}` : ''}; esperando que el agente confirme una posición del cursor.`
          : remote.inputStatus === 'requesting'
            ? 'Solicitando control al agente remoto.'
            : remote.inputStatus === 'denied'
              ? 'El agente remoto rechazó la autorización de control.'
              : 'El control remoto está desactivado.',
      status: !remote.canControl
        ? 'pending'
        : remote.inputStatus === 'ready'
          ? remote.pointerDiagnostics.status === 'error' ||
            remote.pointerDiagnostics.status === 'denied'
            ? 'error'
            : remote.pointerDiagnostics.status === 'applied' ||
                remote.pointerDiagnostics.status === 'position'
              ? 'done'
              : 'active'
          : remote.inputStatus === 'denied'
            ? 'error'
            : remote.inputStatus === 'requesting'
              ? 'active'
              : 'pending'
    },
    {
      label: 'Captura remota',
      detail:
        remote.captureStatusMessage ??
        (remote.captureStatus === 'ready'
          ? 'El agente informa que la captura está disponible.'
          : remote.captureStatus === 'recovering'
            ? 'El agente intenta recuperar la captura.'
            : remote.captureStatus === 'unavailable'
              ? 'El agente informa que la captura no está disponible.'
              : captureProvider
                ? `CaptureManager eligió ${captureProvider}.`
                : remote.captureDiagnostics
                  ? `Estado de captura reportado: ${remote.captureDiagnostics.streamState ?? 'no informado'}.`
                  : 'Esperando el diagnóstico real del agente.'),
      status:
        remote.captureStatus === 'unavailable'
          ? 'error'
          : remote.captureStatus === 'recovering'
            ? 'warning'
            : remote.captureStatus === 'ready' || captureProvider
              ? 'done'
              : remote.captureDiagnostics || remote.peerState === 'connected'
                ? 'active'
                : 'pending'
    },
    {
      label: 'Primer frame recibido',
      detail: remote.frameStatus.hasReceived
        ? 'El visor ya recibió y mostró imagen remota.'
        : 'Aún no se ha mostrado ningún frame remoto.',
      status: remote.frameStatus.hasReceived
        ? 'done'
        : remote.captureStatus === 'unavailable'
          ? 'error'
          : remote.peerState === 'connected'
            ? 'active'
            : 'pending'
    },
    {
      label: 'Transmisión en vivo verificada',
      detail: remote.frameStatus.isLive
        ? 'WebRTC está conectada y hay frames recientes confirmados por el visor.'
        : remote.frameStatus.hasReceived
          ? 'Hay una imagen previa, pero no se confirma que sigan llegando frames recientes.'
          : 'Se marcará en vivo solo después de comprobar frames recientes.',
      status: remote.frameStatus.isLive
        ? 'done'
        : remote.captureStatus === 'unavailable'
          ? 'error'
          : remote.frameStatus.hasReceived
            ? 'warning'
            : 'pending'
    }
  ]

  const pointerPosition =
    session.device.operatingSystem === 'Windows' &&
    remote.inputStatus === 'ready' &&
    remoteCursorMode === 'smooth' &&
    remote.captureDiagnostics?.cursorVisible !== true &&
    remote.pointerDiagnostics.appliedX !== null &&
    remote.pointerDiagnostics.appliedY !== null &&
    frameDimensions.width > 0 &&
    frameDimensions.height > 0 &&
    stageDimensions.width > 0 &&
    stageDimensions.height > 0
      ? (() => {
          const scaleFactor =
            scale === 'original'
              ? 1
              : Math.min(
                  stageDimensions.width / frameDimensions.width,
                  stageDimensions.height / frameDimensions.height
                )
          const renderedWidth = frameDimensions.width * scaleFactor
          const renderedHeight = frameDimensions.height * scaleFactor
          return {
            left:
              (stageDimensions.width - renderedWidth) / 2 +
              remote.pointerDiagnostics.appliedX! * renderedWidth,
            top:
              (stageDimensions.height - renderedHeight) / 2 +
              remote.pointerDiagnostics.appliedY! * renderedHeight
          }
        })()
      : null

  const copyConnectionProgress = async (): Promise<void> => {
    const copiedAt = new Date().toISOString()
    const report = [
      '# JRemote Desktop · Informe de progreso',
      `Copiado: ${copiedAt}`,
      `Dispositivo: ${session.device.name} (ID ${session.device.id})`,
      '',
      '## Pasos de conexión',
      ...connectionSteps.map((step) => `- [${step.status}] ${step.label}: ${step.detail}`),
      '',
      '## Eventos enviados por JRemote Agent',
      ...(remote.agentProgressEvents.length > 0
        ? remote.agentProgressEvents.map(
            (event) =>
              `- [${new Date(event.receivedAtMs).toISOString()}] [${event.status}] ${progressStageLabel(event.stage)}: ${event.message} (Agente T+${(event.elapsedMs / 1000).toFixed(1)} s)`
          )
        : ['Todavía no se recibieron eventos del agente.']),
      '',
      '## Métricas WebRTC',
      `Codec: ${remote.metrics.codec}; FPS recibidos/decodificados/renderizados: ${remote.metrics.receivedFps.toFixed(1)}/${remote.metrics.decodedFps.toFixed(1)}/${remote.metrics.renderedFps.toFixed(1)}; bitrate: ${remote.metrics.bitrateKbps.toFixed(0)} kbps; RTT: ${remote.metrics.rttMs === null ? '—' : `${remote.metrics.rttMs.toFixed(1)} ms`}; ruta ICE: ${remote.metrics.candidateType}`,
      '',
      '## Diagnóstico de captura',
      `Estado: ${remote.captureStatus}; PipeWire: ${remote.captureDiagnostics?.streamState ?? 'No informado'}; FPS: ${remote.captureDiagnostics?.framesPerSecond.toFixed(1) ?? 'No informado'}; cursor integrado: ${captureBooleanLabel(remote.captureDiagnostics?.cursorVisible)}; error del cursor: ${remote.captureDiagnostics?.cursorError ?? 'No informado'}; último error: ${remote.captureDiagnostics?.lastError ?? 'No informado'}`,
      '',
      '## Diagnóstico de control remoto',
      `Permiso visor: ${remote.canControl ? 'habilitado' : 'solo visualización'}; estado: ${remote.inputStatus}; ${isWindowsAgent ? `modo de cursor: ${cursorModeLabel}; ` : ''}canal de puntero: ${remote.pointerDiagnostics.channelState}; última posición solicitada: ${remote.pointerDiagnostics.requestedX?.toFixed(3) ?? '—'}, ${remote.pointerDiagnostics.requestedY?.toFixed(3) ?? '—'}; posición confirmada por Windows: ${remote.pointerDiagnostics.appliedX?.toFixed(3) ?? '—'}, ${remote.pointerDiagnostics.appliedY?.toFixed(3) ?? '—'}; pantalla: ${remote.pointerDiagnostics.screenWidth ?? '—'} × ${remote.pointerDiagnostics.screenHeight ?? '—'}; método: ${remote.pointerDiagnostics.inputMethod ?? 'No informado'}; confirmación: ${remote.pointerDiagnostics.confirmationMs === null ? '—' : `${remote.pointerDiagnostics.confirmationMs.toFixed(1)} ms`}; aplicación: ${remote.pointerDiagnostics.applyMs === null ? '—' : `${remote.pointerDiagnostics.applyMs.toFixed(1)} ms`}; último error: ${remote.pointerDiagnostics.error ?? 'No informado'}`
    ].join('\n')
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('El portapapeles no está disponible en esta ventana.')
      }
      await navigator.clipboard.writeText(report)
      setReportCopied(true)
    } catch (error) {
      onError(
        error instanceof Error
          ? `No se pudo copiar el informe: ${error.message}`
          : 'No se pudo copiar el informe al portapapeles.'
      )
    }
  }

  return (
    <div className="session-page">
      <header className="session-header">
        <button className="session-back" onClick={requestDisconnect}>
          <Icon name="chevron" size={18} />
          <span>Salir</span>
        </button>
        <div className="session-device">
          <div className="device-glyph session-glyph">
            <Icon name="monitor" size={17} />
          </div>
          <div>
            <strong>{session.device.name}</strong>
            <span>ID {session.device.id}</span>
          </div>
          <span className="session-demo-pill">WebRTC</span>
        </div>
        <div className="session-metrics">
          <span>
            <span className={`status-dot ${remote.state === 'connected' ? 'success' : 'muted'}`} />
            {stateLabel}
          </span>
          <span title="Métricas WebRTC de recepción">
            {remote.metrics.codec} · {remote.metrics.receivedFps.toFixed(0)} FPS ·{' '}
            {remote.metrics.bitrateKbps.toFixed(0)} kbps · RTT{' '}
            {remote.metrics.rttMs === null ? '—' : `${remote.metrics.rttMs.toFixed(0)} ms`}
          </span>
        </div>
        <button
          ref={activityButtonRef}
          className={`session-activity-trigger ${activityOpen ? 'active' : ''}`}
          onClick={() => {
            setReportCopied(false)
            setActivityOpen(true)
          }}
          aria-haspopup="dialog"
          aria-expanded={activityOpen}
          aria-controls="connection-activity-panel"
        >
          <Icon name="activity" size={16} />
          <span>Ver detalles</span>
        </button>
        <button
          className="icon-button"
          title="Pantalla completa"
          onClick={() => void toggleFullscreen()}
        >
          <Icon name="maximize" size={17} />
        </button>
        <button className="button button-danger" onClick={requestDisconnect}>
          Desconectar
        </button>
      </header>
      <div className="session-workspace">
        <div className="session-stage" ref={stageRef}>
          <video
            ref={videoRef}
            className={`remote-video ${scale === 'original' ? 'original-scale' : ''}`}
            autoPlay
            playsInline
            muted={!audioEnabled}
            aria-label="Pantalla remota"
            tabIndex={remote.canControl ? 0 : -1}
            onPointerMove={onPointerMove}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerCancel={releaseInput}
            onWheel={onWheel}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            onBlur={releaseInput}
            onContextMenu={(event) => {
              if (remote.inputStatus === 'ready') event.preventDefault()
            }}
            onLoadedMetadata={(event) =>
              updateFrameDimensions(event.currentTarget.videoWidth, event.currentTarget.videoHeight)
            }
          />
          {remote.frameUrl && (
            <img
              ref={frameImageRef}
              className="remote-video remote-frame"
              src={remote.frameUrl}
              alt="Pantalla remota"
              onLoad={(event) =>
                updateFrameDimensions(
                  event.currentTarget.naturalWidth,
                  event.currentTarget.naturalHeight
                )
              }
            />
          )}
          {pointerPosition && (
            <svg
              className="remote-cursor-overlay"
              style={{ left: pointerPosition.left, top: pointerPosition.top }}
              viewBox="0 0 18 26"
              aria-hidden="true"
            >
              <path
                d="M1 1v19l5-5 4 9 3-1.5-4-8H17L1 1Z"
                fill="white"
                stroke="black"
                strokeLinejoin="round"
                strokeWidth="1.5"
              />
            </svg>
          )}
          {(remote.isVideoReconfiguring || (!remote.stream && !remote.frameUrl)) && (
            <div
              className={`stream-empty ${remote.isVideoReconfiguring ? 'stream-reconfiguring' : ''}`}
              role={remote.isVideoReconfiguring ? 'status' : undefined}
            >
              {remote.isVideoReconfiguring ? (
                <>
                  <span className="eyebrow">AJUSTANDO VÍDEO</span>
                  <h2>
                    Aplicando {remote.videoSettings.height}p · {remote.videoSettings.fps} FPS
                  </h2>
                  <p>Esperando el primer frame con la nueva configuración.</p>
                  <span className="spinner" aria-label="Aplicando configuración" />
                </>
              ) : (
                <>
                  <div className="stream-illustration">
                    <div className="stream-screen">
                      <Icon name="monitor" size={32} />
                      <span className="stream-screen-glow" />
                    </div>
                    <span className="stream-orbit orbit-one" />
                    <span className="stream-orbit orbit-two" />
                  </div>
                  <span className="eyebrow">SESIÓN REMOTA</span>
                  <h2>
                    {remote.state === 'failed' ? 'No se pudo conectar' : 'Esperando la transmisión'}
                  </h2>
                  <p>
                    {remote.state === 'failed'
                      ? 'Comprueba que el agente remoto esté activo y que el backend permita la señalización de escritorio.'
                      : 'El vídeo y el audio aparecerán cuando el agente remoto complete la negociación WebRTC.'}
                  </p>
                  <div className="stream-state">
                    <span
                      className={`status-dot ${remote.state === 'connected' ? 'success' : 'muted'}`}
                    />
                    {stateLabel}
                  </div>
                  <div className="session-diagnostics" aria-label="Diagnóstico de conexión">
                    <span>
                      <i className={`diagnostic-dot ${remote.signalingState}`} />
                      Señalización: {signalingStatus}
                    </span>
                    <span>
                      <i className={`diagnostic-dot ${remote.peerState}`} />
                      WebRTC: {peerStatus}
                    </span>
                    <span>
                      <i className={`diagnostic-dot ${remote.screenChannelState}`} />
                      Canal de vídeo: {channelStatus}
                    </span>
                    {remote.metrics.candidateType !== '—' && (
                      <span>Ruta ICE: {remote.metrics.candidateType}</span>
                    )}
                  </div>
                  {(remote.state === 'failed' || remote.state === 'closed') && (
                    <button className="button button-secondary" onClick={remote.retry}>
                      <Icon name="refresh" size={15} /> Reintentar conexión
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {fullscreen && (
            <button className="fullscreen-exit" onClick={() => void toggleFullscreen()}>
              Salir de pantalla completa <Icon name="close" size={15} />
            </button>
          )}
        </div>
      </div>
      <footer className="session-toolbar">
        <div className="toolbar-group">
          <button className="toolbar-control" onClick={() => void toggleFullscreen()}>
            <Icon name="maximize" size={17} />
            <span>Pantalla completa</span>
          </button>
          <button
            className={`toolbar-control ${scale === 'original' ? 'active' : ''}`}
            onClick={() => setScale(scale === 'fit' ? 'original' : 'fit')}
          >
            <Icon name="monitor" size={17} />
            <span>{scale === 'fit' ? 'Ajustar' : 'Escala original'}</span>
          </button>
        </div>
        <div className="toolbar-group toolbar-center">
          {isWindowsAgent && (
            <label className="toolbar-control toolbar-quality">
              <span>Cursor</span>
              <select
                aria-label="Modo del cursor remoto"
                className="toolbar-select"
                value={remoteCursorMode}
                disabled={remote.inputStatus === 'ready' || remote.inputStatus === 'requesting'}
                onChange={(event) => {
                  if (
                    event.currentTarget.value === 'smooth' ||
                    event.currentTarget.value === 'native'
                  ) {
                    setRemoteCursorMode(event.currentTarget.value)
                  }
                }}
              >
                <option value="smooth">Fluido</option>
                <option value="native">Nativo</option>
              </select>
            </label>
          )}
          <button
            className={`toolbar-control ${remote.inputStatus === 'ready' ? 'active' : ''}`}
            disabled={!remote.canControl}
            onClick={() => remote.toggleControl(remoteCursorMode)}
          >
            <Icon name="keyboard" size={17} />
            <span>
              {remote.inputStatus === 'ready'
                ? 'Desactivar control'
                : remote.inputStatus === 'requesting'
                  ? 'Esperando permiso…'
                  : remote.inputStatus === 'denied'
                    ? 'Control rechazado'
                    : 'Solicitar control'}
            </span>
          </button>
          <label className="toolbar-control toolbar-quality">
            <Icon name="monitor" size={17} />
            <select
              aria-label="Resolución del vídeo remoto"
              className="toolbar-select"
              value={remote.videoSettings.height}
              onChange={(event) => {
                const height = Number(event.currentTarget.value)
                if (
                  height === 360 ||
                  height === 480 ||
                  height === 720 ||
                  height === 900 ||
                  height === 1080
                ) {
                  remote.setVideoSettings(height, remote.videoSettings.fps)
                }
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
            <select
              aria-label="Frecuencia de vídeo"
              className="toolbar-select"
              value={remote.videoSettings.fps}
              onChange={(event) => {
                const fps = Number(event.currentTarget.value)
                if (fps === 15 || fps === 24 || fps === 30 || fps === 45 || fps === 60) {
                  remote.setVideoSettings(remote.videoSettings.height, fps)
                }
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
            className={`toolbar-control ${audioEnabled && !audioPlaybackBlocked ? 'active' : ''}`}
            onClick={() => void toggleAudio()}
            disabled={!hasRemoteAudio}
            aria-label={audioEnabled ? 'Silenciar audio remoto' : 'Activar audio remoto'}
            title={
              !hasRemoteAudio
                ? 'Esperando pista de audio remota'
                : audioPlaybackBlocked
                  ? 'Reintentar audio'
                  : undefined
            }
          >
            <Icon name={audioEnabled && !audioPlaybackBlocked ? 'volume' : 'volumeOff'} size={17} />
            <span>
              {!hasRemoteAudio
                ? 'Sin audio'
                : audioPlaybackBlocked
                  ? 'Reintentar audio'
                  : audioEnabled
                    ? 'Silenciar'
                    : 'Activar audio'}
            </span>
          </button>
          {hasRemoteAudio && (
            <label className="toolbar-control toolbar-volume">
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
            </label>
          )}
          <button
            className="toolbar-control"
            onClick={() => onPending('Transferencia de archivos')}
          >
            <Icon name="transfer" size={17} />
            <span>Archivos</span>
          </button>
        </div>
        <div className="toolbar-group">
          <button className="toolbar-control" onClick={() => onPending('Configuración de sesión')}>
            <Icon name="settings" size={17} />
            <span>Sesión</span>
          </button>
          <span className="toolbar-secure">
            <Icon name="shield" size={14} /> WebRTC segura
          </span>
        </div>
      </footer>
      <div
        className={`connection-activity-overlay ${activityOpen ? 'is-open' : ''}`}
        aria-hidden={!activityOpen}
      >
        <button
          className="connection-activity-backdrop"
          aria-label="Cerrar panel de diagnóstico"
          tabIndex={activityOpen ? 0 : -1}
          onClick={() => setActivityOpen(false)}
        />
        <aside
          ref={activityPanelRef}
          id="connection-activity-panel"
          className="connection-activity-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="connection-activity-title"
          inert={!activityOpen}
        >
          <header className="connection-activity-header">
            <div>
              <span className="eyebrow">SESIÓN REMOTA</span>
              <h2 id="connection-activity-title">Progreso y diagnóstico</h2>
            </div>
            <div className="connection-activity-header-actions">
              <button
                className="activity-copy-button"
                onClick={() => void copyConnectionProgress()}
                title="Copiar pasos, eventos y métricas"
              >
                <Icon name="copy" size={14} />
                <span>{reportCopied ? 'Copiado' : 'Copiar informe'}</span>
              </button>
              <button
                ref={activityCloseButtonRef}
                className="icon-button"
                onClick={() => setActivityOpen(false)}
                aria-label="Cerrar panel de diagnóstico"
                title="Cerrar"
              >
                <Icon name="close" size={18} />
              </button>
            </div>
          </header>
          <div className="connection-activity-content">
            <section
              className={`activity-live-card ${remote.frameStatus.isLive ? 'is-live' : ''}`}
              role="status"
              aria-live="polite"
            >
              <span
                className={`activity-live-indicator ${remote.frameStatus.isLive ? 'is-live' : ''}`}
              />
              <div>
                <strong>
                  {remote.frameStatus.isLive
                    ? 'LIVE · Transmitiendo correctamente'
                    : 'Transmisión sin confirmar'}
                </strong>
                <p>
                  {remote.frameStatus.isLive
                    ? 'WebRTC está conectada y el visor acaba de recibir frames de vídeo.'
                    : 'LIVE aparecerá solo al confirmar conexión WebRTC y recepción reciente de frames.'}
                </p>
              </div>
            </section>

            <section
              className="connection-activity-section"
              aria-labelledby="connection-steps-title"
            >
              <h3 id="connection-steps-title">Pasos de conexión</h3>
              <ol className="connection-steps">
                {connectionSteps.map((step, index) => (
                  <li className={`connection-step step-${step.status}`} key={step.label}>
                    <span className="connection-step-marker" aria-hidden="true">
                      {step.status === 'done' ? (
                        <Icon name="check" size={14} />
                      ) : step.status === 'active' ? (
                        <span className="spinner" />
                      ) : step.status === 'error' ? (
                        '!'
                      ) : (
                        index + 1
                      )}
                    </span>
                    <div className="connection-step-copy">
                      <div className="connection-step-heading">
                        <strong>{step.label}</strong>
                        <span>
                          {step.status === 'done'
                            ? 'Listo'
                            : step.status === 'active'
                              ? 'En curso'
                              : step.status === 'warning'
                                ? 'Aviso'
                                : step.status === 'error'
                                  ? 'Problema'
                                  : 'Pendiente'}
                        </span>
                      </div>
                      <p>{step.detail}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>

            <section className="connection-activity-section" aria-labelledby="agent-progress-title">
              <h3 id="agent-progress-title">Eventos enviados por JRemote Agent</h3>
              {remote.agentProgressEvents.length > 0 ? (
                <ol className="agent-progress-list">
                  {remote.agentProgressEvents.map((event) => {
                    const ongoing = event.status === 'started' || event.status === 'active'
                    const eventStatusLabel =
                      event.status === 'completed'
                        ? 'Confirmado'
                        : event.status === 'active'
                          ? 'En curso'
                          : event.status === 'started'
                            ? 'Iniciado'
                            : event.status === 'warning'
                              ? 'Aviso'
                              : event.status === 'error'
                                ? 'Error'
                                : 'Informativo'
                    return (
                      <li
                        className={`agent-progress-event agent-event-${event.status}`}
                        key={event.sequence}
                      >
                        <span className="agent-progress-marker" aria-hidden="true">
                          {event.status === 'completed' ? (
                            <Icon name="check" size={12} />
                          ) : ongoing ? (
                            <span className="spinner" />
                          ) : event.status === 'info' ? (
                            <Icon name="activity" size={12} />
                          ) : (
                            '!'
                          )}
                        </span>
                        <div className="agent-progress-copy">
                          <div className="connection-step-heading">
                            <strong>{progressStageLabel(event.stage)}</strong>
                            <span>{eventStatusLabel}</span>
                          </div>
                          <p>{event.message}</p>
                          <small>
                            Agente T+{(event.elapsedMs / 1000).toFixed(1)} s ·{' '}
                            {new Date(event.receivedAtMs).toLocaleTimeString()}
                          </small>
                        </div>
                      </li>
                    )
                  })}
                </ol>
              ) : (
                <p className="activity-empty">
                  Esperando eventos del agente. Se mostrarán al abrirse el canal de datos WebRTC.
                </p>
              )}
            </section>

            <section className="connection-activity-section" aria-labelledby="remote-state-title">
              <h3 id="remote-state-title">Estado reportado por el equipo remoto</h3>
              <dl className="remote-state-grid">
                <div>
                  <dt>Sistema operativo del agente</dt>
                  <dd>{agentOsLabel || 'Esperando reporte del agente'}</dd>
                </div>
                <div>
                  <dt>Sesión gráfica</dt>
                  <dd>
                    {progressDetailString(latestAgentEnvironment, 'sessionType') ?? 'No informado'}
                  </dd>
                </div>
                <div>
                  <dt>Proveedor de captura</dt>
                  <dd>{captureProvider ?? 'No informado'}</dd>
                </div>
                <div>
                  <dt>Control remoto</dt>
                  <dd>
                    {remote.canControl
                      ? remote.inputStatus === 'ready'
                        ? 'Habilitado'
                        : remote.inputStatus === 'denied'
                          ? 'Rechazado por el agente'
                          : 'Disponible, no activado'
                      : 'No autorizado para el visor'}
                  </dd>
                </div>
                <div>
                  <dt>Canal del puntero</dt>
                  <dd>{remote.pointerDiagnostics.channelState}</dd>
                </div>
                {isWindowsAgent && (
                  <div>
                    <dt>Modo de cursor</dt>
                    <dd>
                      {remote.inputStatus === 'ready' ? 'Activo' : 'Seleccionado'} ·{' '}
                      {cursorModeLabel}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Última posición del puntero</dt>
                  <dd>
                    {remote.pointerDiagnostics.appliedX === null ||
                    remote.pointerDiagnostics.appliedY === null
                      ? 'Sin confirmación del agente'
                      : `${remote.pointerDiagnostics.appliedX.toFixed(3)}, ${remote.pointerDiagnostics.appliedY.toFixed(3)} (${remote.pointerDiagnostics.screenWidth ?? '—'} × ${remote.pointerDiagnostics.screenHeight ?? '—'})`}
                  </dd>
                </div>
                <div>
                  <dt>API de entrada / estado</dt>
                  <dd>
                    {remote.pointerDiagnostics.inputMethod ?? 'No informado'} ·{' '}
                    {remote.pointerDiagnostics.status}
                  </dd>
                </div>
                <div>
                  <dt>Último error de puntero</dt>
                  <dd>{remote.pointerDiagnostics.error ?? 'Ninguno informado'}</dd>
                </div>
                <div>
                  <dt>Cursor integrado en la captura</dt>
                  <dd>{captureBooleanLabel(remote.captureDiagnostics?.cursorVisible)}</dd>
                </div>
                <div>
                  <dt>Error al dibujar el cursor</dt>
                  <dd>{remote.captureDiagnostics?.cursorError ?? 'Ninguno informado'}</dd>
                </div>
                <div>
                  <dt>PipeWire</dt>
                  <dd>{remote.captureDiagnostics?.streamState ?? 'No informado'}</dd>
                </div>
                <div>
                  <dt>Nodo PipeWire</dt>
                  <dd>{remote.captureDiagnostics?.nodeId ?? 'No informado'}</dd>
                </div>
                <div>
                  <dt>FPS de captura</dt>
                  <dd>
                    {remote.captureDiagnostics
                      ? remote.captureDiagnostics.framesPerSecond.toFixed(1)
                      : 'No informado'}
                  </dd>
                </div>
                <div>
                  <dt>Último frame en el visor</dt>
                  <dd>
                    {remote.frameStatus.lastFrameAgeMs === null
                      ? 'No recibido'
                      : `${(remote.frameStatus.lastFrameAgeMs / 1000).toFixed(1)} s`}
                  </dd>
                </div>
                <div>
                  <dt>Pantalla bloqueada</dt>
                  <dd>{captureBooleanLabel(remote.captureDiagnostics?.screenLocked)}</dd>
                </div>
                <div>
                  <dt>Sistema suspendido</dt>
                  <dd>{captureBooleanLabel(remote.captureDiagnostics?.systemSuspended)}</dd>
                </div>
                <div>
                  <dt>Sesión gráfica activa</dt>
                  <dd>{captureBooleanLabel(remote.captureDiagnostics?.loginSessionActive)}</dd>
                </div>
                <div>
                  <dt>Sesión del portal</dt>
                  <dd>
                    {remote.captureDiagnostics?.portalSessionClosed === true
                      ? 'Cerrada'
                      : remote.captureDiagnostics?.portalSessionClosed === false
                        ? 'Activa'
                        : 'Desconocido'}
                  </dd>
                </div>
                <div>
                  <dt>Persistencia del portal</dt>
                  <dd>{remote.captureDiagnostics?.portalPersistenceStatus ?? 'No informado'}</dd>
                </div>
                <div>
                  <dt>Mutter PowerSaveMode</dt>
                  <dd>
                    {remote.captureDiagnostics?.displayPowerSaveMode === null ||
                    remote.captureDiagnostics?.displayPowerSaveMode === undefined
                      ? 'No informado'
                      : remote.captureDiagnostics.displayPowerSaveMode}
                  </dd>
                </div>
                <div>
                  <dt>Recuperaciones</dt>
                  <dd>{remote.captureDiagnostics?.successfulRecoveries ?? 'No informado'}</dd>
                </div>
                <div>
                  <dt>Duración de la última recuperación</dt>
                  <dd>
                    {remote.captureDiagnostics?.lastRecoveryMs === null ||
                    remote.captureDiagnostics?.lastRecoveryMs === undefined
                      ? 'No informado'
                      : `${remote.captureDiagnostics.lastRecoveryMs} ms`}
                  </dd>
                </div>
                <div>
                  <dt>Errores de buffer / dequeue vacíos</dt>
                  <dd>
                    {remote.captureDiagnostics
                      ? `${remote.captureDiagnostics.bufferErrors} / ${remote.captureDiagnostics.emptyDequeues}`
                      : 'No informado'}
                  </dd>
                </div>
                <div>
                  <dt>Último error de captura</dt>
                  <dd>{remote.captureDiagnostics?.lastError ?? 'No informado'}</dd>
                </div>
              </dl>
              <p className="activity-disclaimer">
                Los campos desconocidos significan que el agente aún no los ha informado; el visor
                no infiere ni modifica el estado del equipo remoto.
              </p>
            </section>

            <section className="connection-activity-section" aria-labelledby="webrtc-metrics-title">
              <h3 id="webrtc-metrics-title">Métricas de transmisión y WebRTC</h3>
              <dl className="remote-state-grid">
                <div>
                  <dt>Estado de señalización</dt>
                  <dd>{signalingStatus}</dd>
                </div>
                <div>
                  <dt>Estado WebRTC</dt>
                  <dd>{peerStatus}</dd>
                </div>
                <div>
                  <dt>Canal de datos</dt>
                  <dd>{channelStatus}</dd>
                </div>
                <div>
                  <dt>Codec</dt>
                  <dd>{remote.metrics.codec}</dd>
                </div>
                <div>
                  <dt>FPS capturados / codificados / enviados</dt>
                  <dd>
                    {remote.metrics.captureFps?.toFixed(1) ?? '—'} /{' '}
                    {remote.metrics.encodedFps?.toFixed(1) ?? '—'} /{' '}
                    {remote.metrics.rtpSentFps?.toFixed(1) ?? '—'}
                  </dd>
                </div>
                <div>
                  <dt>FPS recibidos / decodificados / renderizados</dt>
                  <dd>
                    {remote.metrics.receivedFps.toFixed(1)} / {remote.metrics.decodedFps.toFixed(1)}{' '}
                    / {remote.metrics.renderedFps.toFixed(1)}
                  </dd>
                </div>
                <div>
                  <dt>Bitrate recibido / objetivo</dt>
                  <dd>
                    {remote.metrics.bitrateKbps.toFixed(0)} /{' '}
                    {remote.metrics.targetBitrateKbps?.toFixed(0) ?? '—'} kbps
                  </dd>
                </div>
                <div>
                  <dt>RTT / jitter de vídeo</dt>
                  <dd>
                    {remote.metrics.rttMs === null ? '—' : `${remote.metrics.rttMs.toFixed(1)} ms`}{' '}
                    /{' '}
                    {remote.metrics.videoJitterMs === null
                      ? '—'
                      : `${remote.metrics.videoJitterMs.toFixed(1)} ms`}
                  </dd>
                </div>
                <div>
                  <dt>Buffer de jitter de vídeo / audio</dt>
                  <dd>
                    {remote.metrics.videoJitterBufferMs === null
                      ? '—'
                      : `${remote.metrics.videoJitterBufferMs.toFixed(1)} ms`}{' '}
                    /{' '}
                    {remote.metrics.audioJitterBufferMs === null
                      ? '—'
                      : `${remote.metrics.audioJitterBufferMs.toFixed(1)} ms`}
                  </dd>
                </div>
                <div>
                  <dt>Pérdida / retransmisión</dt>
                  <dd>
                    {remote.metrics.lostPacketsPerSecond.toFixed(1)} /{' '}
                    {remote.metrics.retransmittedPacketsPerSecond.toFixed(1)} paquetes/s
                  </dd>
                </div>
                <div>
                  <dt>Encoder / decoder</dt>
                  <dd>
                    {remote.metrics.encoder} / {remote.metrics.decoder}
                  </dd>
                </div>
                <div>
                  <dt>Control de bitrate</dt>
                  <dd>{remote.metrics.bitrateControl}</dd>
                </div>
                <div>
                  <dt>Espera / cola del encoder</dt>
                  <dd>
                    {remote.metrics.captureWaitMs?.toFixed(1) ?? '—'} /{' '}
                    {remote.metrics.encoderQueueMs?.toFixed(1) ?? '—'} ms
                  </dd>
                </div>
                <div>
                  <dt>Escalado / conversión / codificación</dt>
                  <dd>
                    {remote.metrics.scaleMs?.toFixed(1) ?? '—'} /{' '}
                    {remote.metrics.conversionMs?.toFixed(1) ?? '—'} /{' '}
                    {remote.metrics.encodeMs?.toFixed(1) ?? '—'} ms
                  </dd>
                </div>
                <div>
                  <dt>Pipeline encoder / escritura RTP</dt>
                  <dd>
                    {remote.metrics.encoderPipelineMs?.toFixed(1) ?? '—'} /{' '}
                    {remote.metrics.rtpWriteMs?.toFixed(1) ?? '—'} ms
                  </dd>
                </div>
                <div>
                  <dt>Decodificación media por frame</dt>
                  <dd>{remote.metrics.decodeMs?.toFixed(1) ?? '—'} ms</dd>
                </div>
                <div>
                  <dt>CPU / GPU del agente</dt>
                  <dd>
                    {remote.metrics.cpuUsagePercent === null
                      ? '—'
                      : `${remote.metrics.cpuUsagePercent.toFixed(1)}%`}{' '}
                    /{' '}
                    {remote.metrics.gpuUsagePercent === null
                      ? '—'
                      : `${remote.metrics.gpuUsagePercent.toFixed(1)}%`}
                  </dd>
                </div>
                <div>
                  <dt>Ruta ICE seleccionada</dt>
                  <dd>{remote.metrics.candidateType}</dd>
                </div>
              </dl>
              <p className="activity-disclaimer">
                RTT, jitter y permanencia en buffers son métricas distintas; ninguna representa por
                sí sola la latencia total de extremo a extremo.
              </p>
            </section>
          </div>
        </aside>
      </div>
      {showDisconnectConfirm && (
        <div className="modal-backdrop">
          <section
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="disconnect-title"
          >
            <button
              className="icon-button dialog-close"
              onClick={() => setShowDisconnectConfirm(false)}
              aria-label="Cancelar desconexión"
            >
              <Icon name="close" />
            </button>
            <div className="dialog-icon">
              <Icon name="monitor" size={20} />
            </div>
            <span className="eyebrow">SESIÓN REMOTA</span>
            <h2 id="disconnect-title">¿Desconectar de {session.device.name}?</h2>
            <p className="dialog-description">
              Se cerrará la conexión WebRTC y la sesión del backend.
            </p>
            <div className="dialog-actions">
              <button
                className="button button-secondary"
                onClick={() => setShowDisconnectConfirm(false)}
              >
                Seguir conectado
              </button>
              <button className="button button-danger" onClick={onDisconnect}>
                Desconectar
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
