import { useEffect, useRef, useState } from 'react'
import type { RemoteSession } from '../types'
import { Icon } from '../components/Icon'

interface SessionPageProps {
  session: RemoteSession
  stream?: MediaStream | null
  confirmDisconnect: boolean
  onDisconnect: () => void
  onError: (message: string) => void
  onPending: (feature: string) => void
}

export function SessionPage({
  session,
  stream = null,
  confirmDisconnect,
  onDisconnect,
  onError,
  onPending
}: SessionPageProps): React.JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [scale, setScale] = useState<'fit' | 'original'>('fit')
  const [fullscreen, setFullscreen] = useState(false)
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false)

  useEffect(() => {
    const syncFullscreen = (): void => {
      setFullscreen(document.fullscreenElement === stageRef.current)
    }
    document.addEventListener('fullscreenchange', syncFullscreen)
    return () => document.removeEventListener('fullscreenchange', syncFullscreen)
  }, [])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.srcObject = stream
    if (stream) {
      void video.play().catch((error: unknown) => {
        onError(
          error instanceof Error ? error.message : 'No se pudo reproducir la transmisión remota.'
        )
      })
    }
    return () => {
      video.srcObject = null
    }
  }, [stream, onError])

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
            <span>ID {session.device.id.replace(/(\d{3})(?=\d)/g, '$1 ')}</span>
          </div>
          <span className="session-demo-pill">DEMO</span>
        </div>
        <div className="session-metrics">
          <span>
            <span className="status-dot muted" /> Sin transmisión
          </span>
          <span>Latencia —</span>
          <span>Calidad —</span>
        </div>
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
            aria-label="Pantalla remota"
          />
          {!stream && (
            <div className="stream-empty">
              <div className="stream-illustration">
                <div className="stream-screen">
                  <Icon name="monitor" size={32} />
                  <span className="stream-screen-glow" />
                </div>
                <span className="stream-orbit orbit-one" />
                <span className="stream-orbit orbit-two" />
              </div>
              <span className="eyebrow">SESIÓN DE INTERFAZ DEMO</span>
              <h2>Esperando la transmisión</h2>
              <p>
                La sesión de ejemplo no tiene un agente remoto conectado.
                <br />
                El vídeo aparecerá aquí cuando WebRTC esté integrado.
              </p>
              <div className="stream-state">
                <span className="status-dot muted" /> No hay MediaStream disponible
              </div>
              <button
                className="button button-secondary"
                onClick={() => onPending('Reconexión WebRTC')}
              >
                <Icon name="refresh" size={15} /> Reintentar conexión
              </button>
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
          <button className="toolbar-control" onClick={() => onPending('Calidad de imagen')}>
            <Icon name="settings" size={17} />
            <span>Calidad</span>
          </button>
          <button className="toolbar-control" onClick={() => onPending('Resolución remota')}>
            <Icon name="monitor" size={17} />
            <span>Resolución</span>
          </button>
          <button className="toolbar-control" onClick={() => onPending('Combinaciones de teclas')}>
            <Icon name="keyboard" size={17} />
            <span>Teclas</span>
          </button>
          <button className="toolbar-control" onClick={() => onPending('Portapapeles remoto')}>
            <Icon name="clipboard" size={17} />
            <span>Portapapeles</span>
          </button>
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
            <Icon name="shield" size={14} /> DEMO segura
          </span>
        </div>
      </footer>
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
            <p className="dialog-description">Se cerrará esta sesión de interfaz DEMO.</p>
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
