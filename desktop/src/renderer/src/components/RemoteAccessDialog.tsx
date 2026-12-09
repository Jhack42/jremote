import { Icon } from './Icon'
import type { AgentAuthenticationStatus } from '../types'

interface RemoteAccessDialogProps {
  allowed: boolean
  agentAuthentication: AgentAuthenticationStatus | null
  busy: boolean
  error: string | null
  onClose: () => void
  onGrant: () => void
  onRevoke: () => void
}

export function RemoteAccessDialog({
  allowed,
  agentAuthentication,
  busy,
  error,
  onClose,
  onGrant,
  onRevoke
}: RemoteAccessDialogProps): React.JSX.Element {
  const agentNeedsAuthorization =
    agentAuthentication === 'ENROLLMENT_REQUIRED' ||
    agentAuthentication === 'AUTHENTICATION_REQUIRED'
  const credentialRejected = agentAuthentication === 'AUTHENTICATION_REQUIRED'

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
    >
      <section
        className="dialog remote-access-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="remote-access-title"
      >
        <button
          className="icon-button dialog-close"
          onClick={() => !busy && onClose()}
          aria-label="Cerrar diálogo"
          disabled={busy}
        >
          <Icon name="close" />
        </button>
        <div className={`dialog-icon ${allowed ? 'remote-access-icon-allowed' : ''}`}>
          <Icon name="key" size={19} />
        </div>
        <span className="eyebrow">PERMISO DE ESTA SESIÓN</span>
        <h2 id="remote-access-title">
          {allowed
            ? 'Acceso remoto autorizado'
            : credentialRejected
              ? 'Vuelve a autorizar el agente'
              : agentAuthentication === 'ENROLLMENT_REQUIRED'
                ? 'Vincula el agente para continuar'
                : '¿Permitir acceso a esta PC?'}
        </h2>
        <p className="dialog-description">
          {allowed
            ? 'El agente puede aceptar conexiones remotas autorizadas mientras tu sesión de JRemote siga activa. Al cerrar sesión, este permiso se revoca automáticamente.'
            : credentialRejected
              ? 'El backend rechazó la credencial guardada del agente. Primero debes volver a autorizarlo; después se activará el permiso remoto de esta sesión.'
              : agentAuthentication === 'ENROLLMENT_REQUIRED'
                ? 'El agente todavía no está vinculado con JRemote. Completa la vinculación para poder activar el permiso remoto de esta sesión.'
                : 'Si lo permites, el agente podrá aceptar conexiones remotas autorizadas mientras tu sesión de JRemote siga activa. Al cerrar sesión, el permiso se revocará y este equipo dejará de estar disponible.'}
        </p>
        <p className="remote-access-security-note">
          Este permiso es temporal y no elimina la credencial permanente del agente. La vinculación
          no concede acceso a cualquier persona: siguen aplicando la cuenta y los permisos de
          JRemote. El control de teclado y ratón solo está disponible actualmente en Linux.
        </p>
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          {allowed ? (
            <>
              <button className="button button-secondary" onClick={onClose} disabled={busy}>
                Cerrar
              </button>
              <button className="button button-danger" onClick={onRevoke} disabled={busy}>
                {busy ? 'Revocando…' : 'Revocar acceso'}
              </button>
            </>
          ) : (
            <>
              <button className="button button-secondary" onClick={onClose} disabled={busy}>
                Ahora no
              </button>
              <button className="button button-primary" onClick={onGrant} disabled={busy}>
                {busy
                  ? agentNeedsAuthorization
                    ? 'Preparando autorización…'
                    : 'Autorizando…'
                  : credentialRejected
                    ? 'Volver a autorizar agente'
                    : agentAuthentication === 'ENROLLMENT_REQUIRED'
                      ? 'Vincular agente'
                      : 'Permitir durante esta sesión'}
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  )
}
