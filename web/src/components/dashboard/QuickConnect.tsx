'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { backendCapabilities, connectionsService } from '@/services'
import { useAppContext } from '@/components/providers/AppProviders'
import { Icon } from '@/components/ui/Icon'

export function QuickConnect(): React.JSX.Element {
  const [deviceId, setDeviceId] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const router = useRouter()
  const { toast, user, authReady } = useAppContext()

  const connect = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const id = deviceId.trim()
    if (!/^[\da-zA-Z-]{4,64}$/.test(id)) {
      setError('Introduce un ID válido (4–64 caracteres alfanuméricos).')
      return
    }
    if (!user) {
      toast(authReady ? 'Inicia sesión para solicitar una conexión.' : 'Estamos verificando tu sesión. Inténtalo de nuevo en un momento.', 'info')
      return
    }
    if (!backendCapabilities.remoteSessions) {
      toast('El backend Quarkus actual aún no implementa dispositivos ni sesiones remotas.', 'info')
      return
    }

    setError('')
    setLoading(true)
    try {
      const session = await connectionsService.start(id)
      toast('Solicitud aceptada por el backend. La transmisión aún no está conectada.', 'info')
      router.push(`/connect/${encodeURIComponent(id)}?sessionId=${encodeURIComponent(session.id)}`)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo iniciar la solicitud de conexión.', 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="quick-connect panel">
      <div className="connect-copy">
        <span className="section-icon"><Icon name="monitor" size={19} /></span>
        <div>
          <div className="section-kicker">CONEXIÓN REMOTA</div>
          <h2>Conectar a un dispositivo</h2>
          <p>Introduce el ID del equipo al que quieres acceder.</p>
        </div>
      </div>
      <form className="connect-form" onSubmit={(event) => void connect(event)}>
        <label className={`id-input-wrap ${error ? 'input-error' : ''}`}>
          <Icon name="monitor" size={17} />
          <span className="sr-only">ID del dispositivo</span>
          <input
            type="text"
            autoComplete="off"
            maxLength={64}
            placeholder="ID del dispositivo"
            value={deviceId}
            onChange={(event) => {
              setDeviceId(event.target.value)
              setError('')
            }}
            aria-invalid={Boolean(error)}
          />
          <span className="input-hint">ID remoto</span>
        </label>
        <button className="button button-primary connect-submit" disabled={loading}>
          {loading ? <><span className="spinner" /> Solicitando</> : <>Conectar <Icon name="arrow" size={16} /></>}
        </button>
      </form>
      <div className="connect-footer">
        {error ? <span className="inline-error" role="alert">{error}</span> : <span><span className="status-dot warning" /> API de dispositivos y sesiones pendiente en Quarkus</span>}
        <span className="text-muted">El ID se valida; no se envía ninguna solicitud al no existir ese endpoint.</span>
      </div>
    </section>
  )
}
