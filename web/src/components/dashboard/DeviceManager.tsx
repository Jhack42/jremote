'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { FormEvent } from 'react'
import type { Device, JRemoteAgentCredentialDto } from '@/types/domain'
import { useAppContext } from '@/components/providers/AppProviders'
import { DeviceCard } from '@/components/dashboard/DeviceCard'
import { DeviceAccessManager } from '@/components/dashboard/DeviceAccessManager'
import { EmptyState } from '@/components/ui/EmptyState'
import { FeedbackPanel } from '@/components/ui/FeedbackPanel'
import { Icon } from '@/components/ui/Icon'
import { PageHeading } from '@/components/ui/PageHeading'
import { Skeleton } from '@/components/ui/Skeleton'
import { backendCapabilities, connectionsService, devicesService, favoritesService } from '@/services'
import { useRemoteData } from '@/hooks/useRemoteData'
import { formatDate } from '@/utils/format'

type DeviceAction =
  | { kind: 'rename' | 'enable'; device: Device }
  | { kind: 'access'; device: Device }
  | { kind: 'register' }
  | { kind: 'credential'; device: Device; credential: JRemoteAgentCredentialDto }
  | null
type StatusFilter = 'all' | 'online' | 'offline'

export function DeviceManager({ favoritesOnly = false }: { favoritesOnly?: boolean }): React.JSX.Element {
  const loadDevices = useCallback(
    () => favoritesOnly ? favoritesService.list() : devicesService.list(),
    [favoritesOnly]
  )
  const { user, toast } = useAppContext()
  const { data, error, loading, reload } = useRemoteData(
    loadDevices,
    Boolean(user) && backendCapabilities.devices,
    user?.id ?? null
  )
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [action, setAction] = useState<DeviceAction>(null)
  const [busy, setBusy] = useState(false)
  const [endingSessions, setEndingSessions] = useState(false)
  const actionRequest = useRef(false)
  const favoriteRequests = useRef(new Set<string>())
  const [pendingFavorites, setPendingFavorites] = useState<ReadonlySet<string>>(new Set())

  const devices = useMemo(() => {
    const source = favoritesOnly ? (data ?? []).filter((device) => device.favorite) : (data ?? [])
    return source.filter((device) => {
      const matchesQuery = `${device.name} ${device.id} ${device.operatingSystem}`
        .toLowerCase()
        .includes(query.toLowerCase())
      const matchesFilter = filter === 'all' ||
        (filter === 'online' && device.status === 'online') ||
        (filter === 'offline' && device.status === 'offline')
      return matchesQuery && matchesFilter
    })
  }, [data, favoritesOnly, filter, query])

  const startSession = async (device: Device): Promise<void> => {
    if (!backendCapabilities.remoteSessions) {
      toast('El backend Quarkus aún no implementa sesiones remotas.', 'info')
      return
    }
    try {
      const session = await connectionsService.start(device.id)
      toast('Solicitud aceptada por el backend. La transmisión todavía no está conectada.', 'info')
      router.push(`/connect/${encodeURIComponent(device.id)}?sessionId=${encodeURIComponent(session.id)}`)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo iniciar la conexión.', 'error')
    }
  }

  const endAllSessions = async (): Promise<void> => {
    if (endingSessions) return
    setEndingSessions(true)
    try {
      await connectionsService.endAll()
      toast('Se terminaron tus sesiones remotas activas.', 'success')
      reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudieron terminar las sesiones.', 'error')
    } finally {
      setEndingSessions(false)
    }
  }

  const toggleFavorite = async (device: Device): Promise<void> => {
    if (favoriteRequests.current.has(device.id)) return
    favoriteRequests.current.add(device.id)
    setPendingFavorites(new Set(favoriteRequests.current))
    try {
      await favoritesService.setFavorite(device.id, !device.favorite)
      toast(device.favorite ? 'Dispositivo quitado de favoritos.' : 'Dispositivo añadido a favoritos.', 'success')
      reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo actualizar el favorito.', 'error')
    } finally {
      favoriteRequests.current.delete(device.id)
      setPendingFavorites(new Set(favoriteRequests.current))
    }
  }

  const saveRename = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!action || action.kind !== 'rename') return
    const formData = new FormData(event.currentTarget)
    const name = String(formData.get('name') ?? '').trim()
    if (name.length < 1 || name.length > 150) {
      toast('El nombre debe tener entre 1 y 150 caracteres.', 'error')
      return
    }
    if (actionRequest.current) return
    actionRequest.current = true
    setBusy(true)
    try {
      const hostname = String(formData.get('hostname') ?? '').trim()
      await devicesService.update(action.device.id, { deviceName: name, hostname })
      setAction(null)
      toast('Nombre del dispositivo actualizado.', 'success')
      reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo cambiar el nombre.', 'error')
    } finally {
      actionRequest.current = false
      setBusy(false)
    }
  }

  const toggleEnabled = async (): Promise<void> => {
    if (!action || action.kind !== 'enable') return
    if (actionRequest.current) return
    actionRequest.current = true
    setBusy(true)
    try {
      const enabled = !action.device.enabled
      await devicesService.setEnabled(action.device.id, enabled)
      setAction(null)
      toast(enabled ? 'Dispositivo habilitado.' : 'Dispositivo deshabilitado.', 'success')
      reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo cambiar el estado del dispositivo.', 'error')
    } finally {
      actionRequest.current = false
      setBusy(false)
    }
  }

  const registerDevice = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const name = String(formData.get('deviceName') ?? '').trim()
    if (!name || name.length > 150) {
      toast('El nombre debe tener entre 1 y 150 caracteres.', 'error')
      return
    }
    if (actionRequest.current) return
    actionRequest.current = true
    setBusy(true)
    try {
      const operatingSystem = formData.get('operatingSystem')
      if (operatingSystem !== 'WINDOWS' && operatingSystem !== 'LINUX' && operatingSystem !== 'MACOS') {
        throw new Error('Selecciona un sistema operativo válido.')
      }
      const result = await devicesService.register({
        deviceName: name,
        hostname: String(formData.get('hostname') ?? '').trim() || null,
        operatingSystem,
        osVersion: null,
        architecture: null,
        agentVersion: null
      })
      setAction({ kind: 'credential', device: result.device, credential: result.credential })
      reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo registrar el dispositivo.', 'error')
    } finally {
      actionRequest.current = false
      setBusy(false)
    }
  }

  const copyCredential = async (token: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(token)
      toast('Credencial copiada. Guárdala de forma segura; no volverá a mostrarse.', 'success')
    } catch {
      toast('No se pudo copiar la credencial en este navegador.', 'error')
    }
  }

  const closeAction = (): void => setAction(null)

  return (
    <div className="page-content subpage">
      <PageHeading
        eyebrow={favoritesOnly ? 'ACCESO RÁPIDO' : 'TU ESPACIO'}
        title={favoritesOnly ? 'Favoritos' : 'Dispositivos'}
        description={favoritesOnly
          ? 'Tus equipos de acceso frecuente, gestionados por el servidor.'
          : 'Administra equipos registrados y revisa su disponibilidad.'}
        action={!favoritesOnly && (
          <div className="device-heading-actions">
            {backendCapabilities.remoteSessions && (
              <button
                className="button button-danger"
                onClick={() => void endAllSessions()}
                disabled={endingSessions}
              >
                <Icon name="close" size={16} /> {endingSessions ? 'Terminando…' : 'Terminar mis sesiones'}
              </button>
            )}
            <button className="button button-primary" onClick={() => setAction({ kind: 'register' })}>
              <Icon name="plus" size={16} /> Añadir dispositivo
            </button>
          </div>
        )}
      />

      <div className="list-toolbar">
        <label className="search-field">
          <Icon name="search" size={16} />
          <span className="sr-only">Buscar dispositivos</span>
          <input
            placeholder="Buscar por nombre o ID…"
            value={query}
            disabled={!backendCapabilities.devices}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="filter-tabs" role="group" aria-label="Filtrar por estado">
          {(['all', 'online', 'offline'] as const).map((value) => (
            <button key={value} className={filter === value ? 'selected' : ''} disabled={!backendCapabilities.devices} onClick={() => setFilter(value)}>
              {value === 'all' ? 'Todos' : value === 'online' ? 'En línea' : 'Desconectados'}
            </button>
          ))}
        </div>
      </div>

      <div className="results-caption">
        {!backendCapabilities.devices ? 'API no disponible' : loading ? 'Cargando dispositivos…' : `${devices.length} ${devices.length === 1 ? 'dispositivo' : 'dispositivos'}`}
      </div>

      {!backendCapabilities.devices ? (
        <EmptyState
          icon={favoritesOnly ? 'star' : 'monitor'}
          title={favoritesOnly ? 'Favoritos no disponibles' : 'Dispositivos no disponibles'}
          description="La API de dispositivos no está habilitada."
        />
      ) : loading ? <Skeleton rows={3} /> : error ? (
        <FeedbackPanel message={error} onRetry={reload} />
      ) : devices.length ? (
        <div className="device-list">
          {devices.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              favoritePending={pendingFavorites.has(device.id)}
              onConnect={(item) => void startSession(item)}
              onFavorite={(item) => void toggleFavorite(item)}
              onEdit={device.permission === 'OWNER' || device.permission === 'ADMIN'
                ? (item) => setAction({ kind: 'rename', device: item })
                : undefined}
              onToggleEnabled={device.permission === 'OWNER' || device.permission === 'ADMIN'
                ? (item) => setAction({ kind: 'enable', device: item })
                : undefined}
              onManageAccess={device.permission === 'OWNER' || device.permission === 'ADMIN'
                ? (item) => setAction({ kind: 'access', device: item })
                : undefined}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          icon={favoritesOnly ? 'star' : 'monitor'}
          title={favoritesOnly ? 'Aún no tienes favoritos' : query ? 'No hay resultados' : 'No hay dispositivos registrados'}
          description={favoritesOnly
            ? 'Marca un dispositivo con la estrella para guardarlo aquí.'
            : query
              ? 'Prueba con otro nombre, ID o filtro.'
              : 'Los equipos aparecerán aquí cuando se registren con el agente Rust.'}
        />
      )}

      {!error && <div className="notice-banner"><Icon name="shield" size={16} /><span>El listado y las acciones dependen del backend. No se muestran datos de ejemplo.</span></div>}

      {action && action.kind !== 'access' && (
        <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && setAction(null)}>
          <section className="dialog" role="dialog" aria-modal="true" aria-labelledby="device-dialog-title">
            <button className="icon-button dialog-close" onClick={() => !busy && closeAction()} aria-label="Cerrar diálogo">
              <Icon name="close" />
            </button>
            <div className="dialog-icon"><Icon name={action.kind === 'rename' ? 'settings' : action.kind === 'credential' ? 'lock' : 'shield'} size={19} /></div>
            <span className="eyebrow">{action.kind === 'credential' ? 'CREDENCIAL DEL AGENTE' : 'GESTIÓN DE DISPOSITIVOS'}</span>
            <h2 id="device-dialog-title">
              {action.kind === 'rename'
                ? 'Editar dispositivo'
                : action.kind === 'enable'
                  ? `${action.device.enabled ? 'Deshabilitar' : 'Habilitar'} dispositivo`
                  : action.kind === 'register'
                    ? 'Registrar dispositivo'
                    : 'Credencial inicial'}
            </h2>
            {action.kind === 'rename' ? (
              <form onSubmit={(event) => void saveRename(event)}>
                <label className="field-label" htmlFor="device-name">Nombre del dispositivo</label>
                <input id="device-name" name="name" className="text-input" minLength={1} maxLength={150} defaultValue={action.device.name} required disabled={busy} />
                <label className="field-label" htmlFor="device-hostname">Hostname</label>
                <input id="device-hostname" name="hostname" className="text-input" maxLength={255} defaultValue={action.device.hostname ?? ''} disabled={busy} />
                <div className="dialog-actions">
                  <button type="button" className="button button-secondary" onClick={closeAction} disabled={busy}>Cancelar</button>
                  <button className="button button-primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar cambios'}</button>
                </div>
              </form>
            ) : action.kind === 'register' ? (
              <form onSubmit={(event) => void registerDevice(event)}>
                <label className="field-label" htmlFor="register-device-name">Nombre del dispositivo</label>
                <input id="register-device-name" name="deviceName" className="text-input" minLength={1} maxLength={150} required disabled={busy} />
                <label className="field-label" htmlFor="register-device-hostname">Hostname (opcional)</label>
                <input id="register-device-hostname" name="hostname" className="text-input" maxLength={255} disabled={busy} />
                <label className="field-label" htmlFor="register-device-os">Sistema operativo</label>
                <select id="register-device-os" name="operatingSystem" className="text-input" defaultValue="LINUX" disabled={busy}>
                  <option value="WINDOWS">Windows</option>
                  <option value="LINUX">Linux</option>
                  <option value="MACOS">macOS</option>
                </select>
                <div className="dialog-actions">
                  <button type="button" className="button button-secondary" onClick={closeAction} disabled={busy}>Cancelar</button>
                  <button className="button button-primary" disabled={busy}>{busy ? 'Registrando…' : 'Registrar'}</button>
                </div>
              </form>
            ) : action.kind === 'credential' ? (
              <>
                <p className="dialog-description">
                  Este token solo se entrega una vez. Cópialo ahora y configúralo en el agente; no se guardará en el navegador.
                </p>
                <label className="field-label" htmlFor="initial-agent-token">Token del agente</label>
                <textarea id="initial-agent-token" className="text-input credential-token" readOnly value={action.credential.token} />
                <p className="dialog-description">Dispositivo: <strong>{action.device.name}</strong>. Expira: {formatDate(action.credential.expiresAt)}.</p>
                <div className="dialog-actions">
                  <button className="button button-secondary" onClick={() => void copyCredential(action.credential.token)}><Icon name="copy" size={14} /> Copiar</button>
                  <button className="button button-primary" onClick={closeAction}>Cerrar y borrar</button>
                </div>
              </>
            ) : (
              <>
                <p className="dialog-description">
                  {action.device.enabled
                    ? <>Se deshabilitará <strong>{action.device.name}</strong> y dejará de estar disponible para conexiones nuevas.</>
                    : <>Se habilitará <strong>{action.device.name}</strong> para que pueda volver a conectarse.</>}
                </p>
                <div className="dialog-actions">
                  <button className="button button-secondary" onClick={closeAction} disabled={busy}>Cancelar</button>
                  <button className="button button-primary" onClick={() => void toggleEnabled()} disabled={busy}>{busy ? 'Actualizando…' : action.device.enabled ? 'Deshabilitar' : 'Habilitar'}</button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
      {action?.kind === 'access' && <DeviceAccessManager device={action.device} onClose={closeAction} />}
    </div>
  )
}
