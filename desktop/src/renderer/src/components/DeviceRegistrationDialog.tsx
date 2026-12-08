import { useState, type FormEvent } from 'react'
import type { DeviceRegistration, DeviceRegistrationRequest } from '../services/backendApi'
import type { LocalDeviceInfo } from '../types'
import { Icon } from './Icon'

interface DeviceRegistrationDialogProps {
  localDevice: LocalDeviceInfo | null
  registration: DeviceRegistration | null
  busy: boolean
  error: string | null
  onClose: () => void
  onRegister: (request: DeviceRegistrationRequest) => Promise<void>
  onCopyCredential: (token: string) => void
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

export function DeviceRegistrationDialog({
  localDevice,
  registration,
  busy,
  error,
  onClose,
  onRegister,
  onCopyCredential
}: DeviceRegistrationDialogProps): React.JSX.Element {
  const [validationError, setValidationError] = useState<string | null>(null)

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (busy || registration) return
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
      osVersion: null,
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
        className="dialog"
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
          {registration ? 'CREDENCIAL DEL AGENTE' : 'NUEVO DISPOSITIVO'}
        </span>
        <h2 id="register-device-title">
          {registration ? 'Credencial inicial' : 'Registrar dispositivo'}
        </h2>
        {registration ? (
          <>
            <p className="dialog-description">
              El dispositivo se creó en tu cuenta. Copia esta credencial ahora: se muestra una sola
              vez y se borrará al cerrar este diálogo. No se guarda en Desktop.
            </p>
            <label className="field-label" htmlFor="initial-agent-token">
              Token del agente
            </label>
            <textarea
              id="initial-agent-token"
              className="text-input credential-token"
              readOnly
              value={registration.credential.token}
            />
            <p className="dialog-description">
              Dispositivo: <strong>{registration.device.deviceName}</strong>
              <br />
              Estado: desconectado hasta que el agente se vincule.
              <br />
              Expira: {new Date(registration.credential.expiresAt).toLocaleString()}.
            </p>
            <div className="dialog-actions">
              <button
                className="button button-secondary"
                onClick={() => onCopyCredential(registration.credential.token)}
                disabled={busy}
              >
                <Icon name="copy" size={14} /> Copiar
              </button>
              <button className="button button-primary" onClick={onClose} disabled={busy}>
                Cerrar y borrar
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <p className="dialog-description">
              Se requiere una sesión iniciada y conexión con el backend. El registro genera una
              credencial inicial para vincular el agente de este equipo.
            </p>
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
                Cancelar
              </button>
              <button className="button button-primary" disabled={busy}>
                {busy ? 'Registrando…' : 'Registrar'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}
