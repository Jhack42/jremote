import { useState, type FormEvent } from 'react'
import type { DeviceRegistration, DeviceRegistrationRequest } from '../services/backendApi'
import type { AgentAuthenticationStatus, LocalDeviceInfo } from '../types'
import { Icon } from './Icon'

interface DeviceRegistrationDialogProps {
  localDevice: LocalDeviceInfo | null
  agentAuthentication: AgentAuthenticationStatus | null
  registration: DeviceRegistration | null
  enrollmentComplete: boolean
  busy: boolean
  error: string | null
  onClose: () => void
  onRegister: (request: DeviceRegistrationRequest) => Promise<void>
  onRetryEnrollment: () => Promise<void>
}

function operatingSystemValue(
  localDevice: LocalDeviceInfo | null
): DeviceRegistrationRequest['operatingSystem'] {
  switch (localDevice?.operatingSystem) {
    case 'Windows':
      return 'WINDOWS'
    case 'Linux':
      return 'LINUX'
    case 'macOS':
      return 'MACOS'
    default:
      return 'OTHER'
  }
}

interface DeviceAuthorizationConsentProps {
  checked: boolean
  onChange: (checked: boolean) => void
  reauthorizingAgent: boolean
}

function DeviceAuthorizationConsent({
  checked,
  onChange,
  reauthorizingAgent
}: DeviceAuthorizationConsentProps): React.JSX.Element {
  return (
    <aside className="device-authorization-notice" aria-labelledby="device-authorization-title">
      <h3 id="device-authorization-title">Vinculación del agente</h3>
      <ul>
        <li>
          {reauthorizingAgent
            ? 'Autorizar una credencial nueva para el agente de este equipo.'
            : 'Registrar este equipo en tu cuenta y guardar la credencial del agente de forma segura.'}
        </li>
        <li>Permitir que el agente se autentique con JRemote y reporte su estado.</li>
        <li>
          Esto no autoriza por sí solo conexiones entrantes; ese permiso se solicita por separado
          durante tu sesión.
        </li>
      </ul>
      <p>
        El control de teclado y ratón está disponible actualmente solo con el agente Linux. Las
        transferencias de archivos y el portapapeles aún no están disponibles.
      </p>
      <label className="device-authorization-check">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <span>
          {reauthorizingAgent
            ? 'Entiendo y autorizo volver a vincular el agente de este equipo.'
            : 'Entiendo y autorizo registrar este equipo y vincular su agente.'}
        </span>
      </label>
    </aside>
  )
}

export function DeviceRegistrationDialog({
  localDevice,
  agentAuthentication,
  registration,
  enrollmentComplete,
  busy,
  error,
  onClose,
  onRegister,
  onRetryEnrollment
}: DeviceRegistrationDialogProps): React.JSX.Element {
  const [validationError, setValidationError] = useState<string | null>(null)
  const [authorizationConsent, setAuthorizationConsent] = useState(false)
  const reauthorizingAgent = agentAuthentication === 'AUTHENTICATION_REQUIRED'

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (busy || registration) return
    if (!authorizationConsent) {
      setValidationError('Confirma que autorizas la vinculación de este equipo.')
      return
    }
    const formData = new FormData(event.currentTarget)
    const deviceName = String(formData.get('deviceName') ?? '').trim()
    const hostname = String(formData.get('hostname') ?? '').trim()
    const operatingSystem = formData.get('operatingSystem')

    if (!deviceName || deviceName.length > 150) {
      setValidationError('El nombre debe tener entre 1 y 150 caracteres.')
      return
    }
    if (
      operatingSystem !== 'WINDOWS' &&
      operatingSystem !== 'LINUX' &&
      operatingSystem !== 'MACOS' &&
      operatingSystem !== 'OTHER'
    ) {
      setValidationError('Selecciona un sistema operativo válido.')
      return
    }
    setValidationError(null)

    void onRegister({
      deviceName,
      hostname: hostname || null,
      operatingSystem,
      osVersion: localDevice?.osVersion ?? null,
      architecture: null,
      agentVersion: null
    })
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
    >
      <section
        className="dialog device-registration-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="register-device-title"
      >
        <button
          className="icon-button dialog-close"
          onClick={() => !busy && onClose()}
          aria-label="Cerrar diálogo"
          disabled={busy}
        >
          <Icon name="close" />
        </button>
        <div className="dialog-icon">
          <Icon name={registration ? 'lock' : 'monitor'} size={19} />
        </div>
        <span className="eyebrow">
          {registration
            ? registration.alreadyRegistered
              ? 'DISPOSITIVO EXISTENTE'
              : 'CREDENCIAL DEL AGENTE'
            : reauthorizingAgent
              ? 'AUTENTICACIÓN DEL AGENTE'
              : 'NUEVO DISPOSITIVO'}
        </span>
        <h2 id="register-device-title">
          {registration
            ? registration.alreadyRegistered
              ? 'Este equipo ya está registrado'
              : 'Credencial inicial'
            : reauthorizingAgent
              ? 'Volver a autorizar este agente'
              : 'Registrar dispositivo'}
        </h2>
        {registration ? (
          <>
            {!enrollmentComplete && (
              <DeviceAuthorizationConsent
                checked={authorizationConsent}
                onChange={setAuthorizationConsent}
                reauthorizingAgent={reauthorizingAgent}
              />
            )}
            <p className="dialog-description">
              {registration.alreadyRegistered
                ? enrollmentComplete
                  ? 'El agente se autenticó con el dispositivo existente. No se creó otro registro ni se reemplazó su credencial.'
                  : reauthorizingAgent
                    ? 'El backend rechazó la credencial actual. Autoriza la emisión de una credencial nueva para volver a vincular este agente.'
                    : 'Este equipo ya está registrado. No se creó otro dispositivo ni se cambió su credencial. Si el agente perdió su credencial, puedes autorizarlo de nuevo.'
                : enrollmentComplete
                  ? 'El dispositivo se registró y el agente Rust se autenticó con el backend. La credencial se guardó en el almacén seguro del sistema.'
                  : 'El dispositivo ya se creó. Desktop está vinculando automáticamente el agente Rust mediante el backend.'}
            </p>
            <p className="dialog-description">
              Dispositivo: <strong>{registration.device.deviceName}</strong>
              <br />
              ID: <code>{registration.device.publicId}</code>
            </p>
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              {!enrollmentComplete && (
                <button className="button button-secondary" onClick={onClose} disabled={busy}>
                  Ahora no
                </button>
              )}
              {enrollmentComplete ? (
                <button className="button button-primary" onClick={onClose} disabled={busy}>
                  Cerrar
                </button>
              ) : (
                <button
                  className="button button-primary"
                  onClick={() => void onRetryEnrollment()}
                  disabled={busy || !authorizationConsent}
                >
                  {busy
                    ? registration.alreadyRegistered
                      ? 'Autorizando…'
                      : 'Vinculando…'
                    : registration.alreadyRegistered
                      ? 'Autorizar agente de nuevo'
                      : 'Reintentar vinculación'}
                </button>
              )}
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <p className="dialog-description">
              {reauthorizingAgent
                ? 'El backend rechazó la credencial guardada. Autoriza la vinculación para que JRemote busque el registro de esta instalación y permita emitir una credencial nueva al agente.'
                : 'Se requiere una sesión iniciada. Al confirmar, JRemote registrará este equipo y entregará una credencial al agente para conectarse con el backend.'}
            </p>
            <DeviceAuthorizationConsent
              checked={authorizationConsent}
              onChange={setAuthorizationConsent}
              reauthorizingAgent={reauthorizingAgent}
            />
            <label className="field-label" htmlFor="register-device-name">
              Nombre del dispositivo
            </label>
            <input
              id="register-device-name"
              name="deviceName"
              className="text-input"
              minLength={1}
              maxLength={150}
              defaultValue={localDevice?.name ?? ''}
              required
              disabled={busy}
              onChange={() => setValidationError(null)}
            />
            <label className="field-label" htmlFor="register-device-hostname">
              Hostname (opcional)
            </label>
            <input
              id="register-device-hostname"
              name="hostname"
              className="text-input"
              maxLength={255}
              defaultValue={localDevice?.name ?? ''}
              disabled={busy}
            />
            <label className="field-label" htmlFor="register-device-os">
              Sistema operativo
            </label>
            <select
              id="register-device-os"
              name="operatingSystem"
              className="text-input"
              defaultValue={operatingSystemValue(localDevice)}
              disabled={busy}
            >
              <option value="WINDOWS">Windows</option>
              <option value="LINUX">Linux</option>
              <option value="MACOS">macOS</option>
              <option value="OTHER">Otro</option>
            </select>
            {(error || validationError) && (
              <p className="inline-error" role="alert">
                {error || validationError}
              </p>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="button button-secondary"
                onClick={onClose}
                disabled={busy}
              >
                Ahora no
              </button>
              <button className="button button-primary" disabled={busy || !authorizationConsent}>
                {busy
                  ? reauthorizingAgent
                    ? 'Reautorizando…'
                    : 'Vinculando…'
                  : reauthorizingAgent
                    ? 'Buscar y autorizar agente'
                    : 'Autorizar y vincular'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}
