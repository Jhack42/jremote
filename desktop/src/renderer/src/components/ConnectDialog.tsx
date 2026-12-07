import { useState } from 'react'
import type { FormEvent } from 'react'
import type { Device } from '../types'
import { Icon } from './Icon'

interface ConnectDialogProps {
  device: Device
  busy: boolean
  error: string | null
  onClose: () => void
  onConnect: (password: string) => void
}

export function ConnectDialog({
  device,
  busy,
  error,
  onClose,
  onConnect
}: ConnectDialogProps): React.JSX.Element {
  const [password, setPassword] = useState('')

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    onConnect(password)
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section className="dialog" role="dialog" aria-modal="true" aria-labelledby="connect-title">
        <button className="icon-button dialog-close" onClick={onClose} aria-label="Cerrar">
          <Icon name="close" />
        </button>
        <div className="dialog-icon">
          <Icon name="lock" size={20} />
        </div>
        <span className="eyebrow">AUTENTICACIÓN DEMO</span>
        <h2 id="connect-title">Conectar con {device.name}</h2>
        <p className="dialog-description">
          Este flujo es una demostración local. No se realizará ninguna conexión de red.
        </p>
        <div className="dialog-device-id">
          <Icon name="monitor" size={16} /> ID {device.id.replace(/(\d{3})(?=\d)/g, '$1 ')}
        </div>
        <form onSubmit={submit}>
          <label className="field-label" htmlFor="access-password">
            Contraseña de acceso
          </label>
          <input
            id="access-password"
            className="text-input"
            type="password"
            autoFocus
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Introduce la contraseña DEMO"
            disabled={busy}
          />
          <p className="field-hint">
            Usa <code>demo</code> para continuar el flujo de prueba.
          </p>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
          <button className="button button-primary dialog-submit" disabled={busy || !password}>
            {busy ? (
              <>
                <span className="spinner" /> Validando…
              </>
            ) : (
              <>
                Iniciar sesión <Icon name="arrow" size={16} />
              </>
            )}
          </button>
        </form>
      </section>
    </div>
  )
}
