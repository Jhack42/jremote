import { useState, type ReactNode } from 'react'
import type { UpdateInstallResult, UpdateState } from '../types'
import { Icon } from './Icon'

interface UpdateNotificationProps {
  open: boolean
  state: UpdateState | null
  onDismiss: () => void
  onDownload: () => Promise<void>
  onInstall: (allowActiveSessions: boolean) => Promise<UpdateInstallResult>
}

export function UpdateNotification({
  open,
  state,
  onDismiss,
  onDownload,
  onInstall
}: UpdateNotificationProps): React.JSX.Element | null {
  const [actionBusy, setActionBusy] = useState(false)
  const [confirmation, setConfirmation] = useState<UpdateInstallResult | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  if (!open || !state) return null

  const dismissible = !actionBusy && state.status !== 'downloading' && state.status !== 'installing'
  const downloading = state.status === 'downloading'
  const downloaded = state.status === 'downloaded'
  const installing = state.status === 'installing'
  const failed = state.status === 'error'

  const handleDownload = async (): Promise<void> => {
    setActionBusy(true)
    setActionError(null)
    try {
      await onDownload()
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'No se pudo descargar la actualización.'
      )
    } finally {
      setActionBusy(false)
    }
  }

  const handleInstall = async (allowActiveSessions: boolean): Promise<void> => {
    setActionBusy(true)
    setActionError(null)
    try {
      const result = await onInstall(allowActiveSessions)
      setConfirmation(result.status === 'confirmation-required' ? result : null)
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'No se pudo preparar la actualización.'
      )
    } finally {
      setActionBusy(false)
    }
  }

  const dismiss = (): void => {
    setConfirmation(null)
    setActionError(null)
    onDismiss()
  }

  return (
    <div className="modal-backdrop update-notification-backdrop">
      <section
        className="dialog update-notification"
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-notification-title"
      >
        {dismissible && (
          <button className="icon-button dialog-close" onClick={dismiss} aria-label="Después">
            <Icon name="close" size={16} />
          </button>
        )}
        <div className="dialog-icon">
          <Icon name={failed ? 'close' : 'refresh'} size={19} />
        </div>
        <div className="eyebrow">JREMOTE DESKTOP</div>
        <h2 id="update-notification-title">
          {confirmation
            ? 'Confirma el cierre de sesiones'
            : downloading
              ? 'Descargando actualización'
              : installing
                ? 'Preparando la instalación'
                : downloaded
                  ? 'Actualización lista'
                  : failed
                    ? 'No se pudo completar la actualización'
                    : '¡Nueva versión disponible!'}
        </h2>
        <p className="dialog-description">
          {confirmation
            ? confirmation.source === 'renderer'
              ? 'Para instalar, se cerrará la conexión remota activa de forma ordenada.'
              : `JRemote Agent está atendiendo ${confirmation.activeSessionCount} ${
                  confirmation.activeSessionCount === 1 ? 'sesión remota' : 'sesiones remotas'
                }. Se cerrarán de forma ordenada antes de reiniciar.`
            : downloading
              ? 'La aplicación seguirá funcionando mientras se descarga la actualización.'
              : installing
                ? 'Cerrando JRemote Agent de forma controlada y preparando el reinicio.'
                : downloaded
                  ? 'JRemote está listo para instalar la nueva versión.'
                  : failed
                    ? (actionError ?? state.message ?? 'Ocurrió un error durante la actualización.')
                    : 'Hay una nueva versión de JRemote disponible.'}
        </p>

        {(state.status === 'update-available' || downloaded || failed) && (
          <div className="update-version-summary">
            <div>
              <span>Versión instalada</span>
              <strong>{state.currentVersion}</strong>
            </div>
            <div>
              <span>Nueva versión</span>
              <strong>{state.availableVersion ?? '—'}</strong>
            </div>
            {state.downloadSize !== null && (
              <div>
                <span>Tamaño</span>
                <strong>{formatBytes(state.downloadSize)}</strong>
              </div>
            )}
          </div>
        )}

        {state.releaseNotes && !confirmation && (
          <div className="update-release-notes">
            <strong>Novedades</strong>
            <div className="update-release-notes-content">
              {renderReleaseNotes(state.releaseNotes)}
            </div>
          </div>
        )}

        {(downloading || downloaded) && (
          <div className="update-download-progress">
            <div
              className="update-progress-track"
              role="progressbar"
              aria-label="Progreso de descarga de actualización"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(state.percent ?? 0)}
            >
              <div
                className="update-progress-fill"
                style={{ width: `${Math.min(100, Math.max(0, state.percent ?? 0))}%` }}
              />
            </div>
            <span>
              {Math.round(state.percent ?? 0)}% · {formatBytes(state.transferred)} /{' '}
              {formatBytes(state.total)}
              {state.bytesPerSecond !== null && state.bytesPerSecond > 0
                ? ` · ${formatBytes(state.bytesPerSecond)}/s`
                : ''}
            </span>
          </div>
        )}

        {actionError && !failed && <p className="inline-error">{actionError}</p>}

        <div className="dialog-actions update-notification-actions">
          {confirmation ? (
            <>
              <button
                className="button button-secondary"
                onClick={() => {
                  dismiss()
                }}
                disabled={actionBusy}
              >
                Después
              </button>
              <button
                className="button button-primary"
                onClick={() => void handleInstall(true)}
                disabled={actionBusy}
              >
                {actionBusy ? <span className="spinner" /> : 'Cerrar sesiones y reiniciar'}
              </button>
            </>
          ) : downloaded ? (
            <>
              <button className="button button-secondary" onClick={dismiss} disabled={actionBusy}>
                Más tarde
              </button>
              <button
                className="button button-primary"
                onClick={() => void handleInstall(false)}
                disabled={actionBusy || state.status === 'installing'}
              >
                {actionBusy ? <span className="spinner" /> : 'Reiniciar ahora'}
              </button>
            </>
          ) : downloading ? (
            <button className="button button-secondary" disabled>
              <span className="spinner" /> Descargando…
            </button>
          ) : installing ? (
            <button className="button button-secondary" disabled>
              <span className="spinner" /> Preparando reinicio…
            </button>
          ) : failed ? (
            <>
              <button className="button button-secondary" onClick={dismiss}>
                Cerrar
              </button>
              {state.availableVersion && (
                <button
                  className="button button-primary"
                  onClick={() => void handleDownload()}
                  disabled={actionBusy}
                >
                  {actionBusy ? <span className="spinner" /> : 'Reintentar descarga'}
                </button>
              )}
            </>
          ) : (
            <>
              <button className="button button-secondary" onClick={dismiss}>
                Después
              </button>
              <button
                className="button button-primary"
                onClick={() => void handleDownload()}
                disabled={actionBusy}
              >
                {actionBusy ? <span className="spinner" /> : 'Actualizar ahora'}
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  )
}

function renderReleaseNotes(value: string): ReactNode {
  const document = new DOMParser().parseFromString(value, 'text/html')
  const nodes = Array.from(document.body.childNodes)

  if (nodes.every((node) => node.nodeType === Node.TEXT_NODE)) {
    return <p>{document.body.textContent}</p>
  }

  const renderNode = (node: ChildNode, key: string): ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent
    if (!(node instanceof HTMLElement)) return null

    const children = Array.from(node.childNodes).map((child, index) =>
      renderNode(child, `${key}-${index}`)
    )

    switch (node.tagName.toLowerCase()) {
      case 'a': {
        const href = node.getAttribute('href')
        if (!href) return children
        try {
          const url = new URL(href)
          if (url.protocol !== 'https:' && url.protocol !== 'http:') return children
          return (
            <a key={key} href={url.href} rel="noreferrer" target="_blank">
              {children}
            </a>
          )
        } catch {
          return children
        }
      }
      case 'p':
        return <p key={key}>{children}</p>
      case 'strong':
      case 'b':
        return <strong key={key}>{children}</strong>
      case 'em':
      case 'i':
        return <em key={key}>{children}</em>
      case 'code':
      case 'tt':
        return <code key={key}>{children}</code>
      case 'br':
        return <br key={key} />
      case 'ul':
        return <ul key={key}>{children}</ul>
      case 'ol':
        return <ol key={key}>{children}</ol>
      case 'li':
        return <li key={key}>{children}</li>
      case 'blockquote':
        return <blockquote key={key}>{children}</blockquote>
      case 'pre':
        return <pre key={key}>{children}</pre>
      case 'script':
      case 'style':
      case 'iframe':
      case 'object':
      case 'svg':
        return null
      default:
        return children
    }
  }

  return nodes.map((node, index) => renderNode(node, `release-note-${index}`))
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`
}
