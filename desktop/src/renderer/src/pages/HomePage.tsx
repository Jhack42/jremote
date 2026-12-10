import { useEffect, useState } from 'react'
import type { Device, LanDevice, LocalDeviceInfo, PageId } from '../types'
import { DeviceCard } from '../components/DeviceCard'
import { Icon } from '../components/Icon'
import {
  findCurrentDevice,
  isCurrentDevice,
  isDeviceOnLocalNetwork
} from '../services/deviceIdentity'

interface HomePageProps {
  devices: Device[]
  lanDevices: LanDevice[]
  localDevice: LocalDeviceInfo | null
  recentDevices: Device[]
  onConnectId: (id: string) => void
  onConnectDevice: (device: Device) => void
  onToggleFavorite: (id: string) => void
  onNavigate: (page: PageId) => void
  loading: boolean
  onCopyId: () => void
  onCopyLanDiagnostic: () => void
  copied: boolean
  backendAvailable: boolean
  localNetworkAvailable: boolean
}

export function HomePage({
  devices,
  lanDevices,
  localDevice,
  recentDevices,
  onConnectId,
  onConnectDevice,
  onToggleFavorite,
  onNavigate,
  loading,
  onCopyId,
  onCopyLanDiagnostic,
  copied,
  backendAvailable,
  localNetworkAvailable
}: HomePageProps): React.JSX.Element {
  const [deviceId, setDeviceId] = useState('')
  const [validationError, setValidationError] = useState('')
  const [localWallpaper, setLocalWallpaper] = useState<string | null>(null)

  const connect = (): void => {
    const normalized = deviceId.trim()
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(normalized)) {
      setValidationError('Introduce el ID UUID válido del dispositivo.')
      return
    }
    setValidationError('')
    onConnectId(normalized)
  }

  const registeredLocalDevice = findCurrentDevice(devices, localDevice)
  const displayedDevices = devices
    .filter((device) => device.status === 'online' && !isCurrentDevice(device, localDevice))
    .slice(0, 3)
  const localCardDevice: Device = {
    ...(registeredLocalDevice ?? {
      id: localDevice?.id ?? 'local-pc',
      name: localDevice?.name ?? 'Mi PC',
      hostname: localDevice?.name,
      operatingSystem: localDevice?.operatingSystem ?? 'Unknown',
      osVersion: localDevice?.osVersion,
      status: 'offline' as const,
      lastSeen: 'Agente Rust no conectado',
      favorite: false
    }),
    name: localDevice?.name ?? registeredLocalDevice?.name ?? 'Mi PC',
    hostname: localDevice?.name ?? registeredLocalDevice?.hostname,
    operatingSystem:
      localDevice?.operatingSystem ?? registeredLocalDevice?.operatingSystem ?? 'Unknown',
    osVersion: localDevice?.osVersion ?? registeredLocalDevice?.osVersion,
    status:
      registeredLocalDevice?.status ??
      (localDevice?.agentStatus === 'connected'
        ? 'online'
        : localDevice?.agentStatus === 'starting'
          ? 'busy'
          : 'offline'),
    lastSeen:
      localDevice?.agentStatus === 'connected'
        ? 'Agente Rust funcionando'
        : 'Agente Rust no conectado',
    favorite: false
  }

  useEffect(() => {
    let active = true
    if (!window.jremote || localDevice?.agentStatus !== 'connected') return

    void window.jremote
      .getLocalWallpaper()
      .then((image) => {
        if (active) setLocalWallpaper(image)
      })
      .catch((error: unknown) => {
        if (active) {
          console.warn('[JRemote Desktop] No se pudo cargar el fondo de este equipo.', error)
        }
      })

    return () => {
      active = false
    }
  }, [localDevice?.agentStatus, localDevice?.id])

  return (
    <div className="page-content home-page">
      <div className="welcome-row">
        <div>
          <div className="eyebrow">JREMOTE · ESPACIO DE TRABAJO</div>
          <h1>
            Todo listo para conectar<span className="title-period">.</span>
          </h1>
          <p className="page-subtitle">
            Accede a tus dispositivos y continúa desde donde lo dejaste.
          </p>
        </div>
        <div className="welcome-date">
          <span className="welcome-spark">✳</span> Tu espacio, en cualquier lugar
        </div>
      </div>

      <section className="quick-connect panel">
        <div className="connect-copy">
          <div className="section-icon">
            <Icon name="monitor" size={19} />
          </div>
          <div>
            <div className="section-kicker">CONEXIÓN RÁPIDA</div>
            <h2>Conectar a un dispositivo</h2>
            <p>Introduce el ID del equipo remoto para comenzar.</p>
          </div>
        </div>
        <div className="connect-form">
          <label className="sr-only" htmlFor="device-id">
            ID del dispositivo
          </label>
          <div className={`id-input-wrap ${validationError ? 'input-error' : ''}`}>
            <Icon name="monitor" size={17} />
            <input
              id="device-id"
              type="text"
              inputMode="text"
              maxLength={36}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              value={deviceId}
              onChange={(event) => {
                setDeviceId(event.target.value.slice(0, 36))
                if (validationError) setValidationError('')
              }}
              onKeyDown={(event) => event.key === 'Enter' && connect()}
            />
            <span className="input-hint">ID remoto</span>
          </div>
          <button
            className="button button-primary connect-submit"
            onClick={connect}
            disabled={loading}
          >
            {loading ? (
              <>
                <span className="spinner" /> Buscando
              </>
            ) : (
              <>
                Conectar <Icon name="arrow" size={16} />
              </>
            )}
          </button>
        </div>
        <div className="connect-footer">
          {validationError ? (
            <span className="inline-error">{validationError}</span>
          ) : (
            <span>
              <span className={`status-dot ${backendAvailable ? 'success' : 'muted'}`} />
              {backendAvailable ? 'Backend conectado' : 'Backend no disponible'}
            </span>
          )}
          <button className="text-button" onClick={() => onNavigate('recent')}>
            Ver conexiones recientes <Icon name="chevron" size={14} />
          </button>
        </div>
      </section>

      <section className="content-section">
        <div className="section-heading">
          <div>
            <h2>Mis dispositivos</h2>
            <p>Este equipo y los equipos asociados a tu espacio</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              className="text-button"
              type="button"
              onClick={onCopyLanDiagnostic}
              title="Copiar diagnóstico de detección en la red local"
            >
              <Icon name="copy" size={14} /> Copiar diagnóstico LAN
            </button>
            <button className="text-button" onClick={() => onNavigate('devices')}>
              Ver todos <Icon name="chevron" size={14} />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
          <DeviceCard
            device={localCardDevice}
            variant="square"
            localNetwork={localNetworkAvailable}
            wallpaperOverride={localWallpaper}
            idLabel={registeredLocalDevice?.id ?? 'No registrado'}
            statusLabel={
              registeredLocalDevice
                ? registeredLocalDevice.status === 'online'
                  ? 'En línea'
                  : registeredLocalDevice.status === 'busy'
                    ? 'Ocupado'
                    : 'Desconectado'
                : localDevice?.agentStatus === 'connected'
                  ? 'Agente funcionando'
                  : localDevice?.agentStatus === 'starting'
                    ? 'Iniciando agente'
                    : localDevice?.agentStatus === 'error'
                      ? 'Error del agente'
                      : localDevice?.agentStatus === 'incompatible'
                        ? 'Versión incompatible'
                        : 'Agente desconectado'
            }
            tag="MI PC"
            copyConfirmed={copied && Boolean(registeredLocalDevice)}
            onCopyId={registeredLocalDevice ? onCopyId : undefined}
            onConnect={onConnectDevice}
            connectDisabled={
              !registeredLocalDevice ||
              registeredLocalDevice.status !== 'online' ||
              localDevice?.agentStatus !== 'connected'
            }
            connectLabel={registeredLocalDevice ? 'Conectar' : 'No registrado'}
          />
          {loading && devices.length === 0 ? (
            <>
              <div className="aspect-square animate-pulse rounded-2xl bg-[var(--surface-raised)]" />
              <div className="aspect-square animate-pulse rounded-2xl bg-[var(--surface-raised)]" />
            </>
          ) : (
            displayedDevices.map((device) => (
              <DeviceCard
                key={device.id}
                device={device}
                variant="square"
                localNetwork={isDeviceOnLocalNetwork(device, lanDevices)}
                tag={isDeviceOnLocalNetwork(device, lanDevices) ? 'RED LOCAL' : 'VÍA SERVIDOR'}
                onConnect={onConnectDevice}
                onToggleFavorite={onToggleFavorite}
              />
            ))
          )}
        </div>
      </section>

      <section className="content-section recent-section">
        <div className="section-heading">
          <div>
            <h2>Actividad reciente</h2>
            <p>Un vistazo a tus últimas sesiones</p>
          </div>
          <button className="text-button" onClick={() => onNavigate('recent')}>
            Ver actividad <Icon name="chevron" size={14} />
          </button>
        </div>
        {recentDevices.length > 0 ? (
          <div className="activity-list">
            {recentDevices.slice(0, 3).map((device, index) => (
              <div className="activity-row" key={`${device.id}-${index}`}>
                <div className="activity-device-icon">
                  <Icon name="monitor" size={16} />
                </div>
                <div className="activity-copy">
                  <strong>{device.name}</strong>
                  <span>{device.id.replace(/(\d{3})(?=\d)/g, '$1 ')}</span>
                </div>
                <span className="activity-type">
                  <span className="status-dot success" /> WebRTC
                </span>
                <span className="activity-time">
                  {index === 0 ? 'Hace un momento' : `${index * 2} días`}
                </span>
                <span className="activity-duration">—</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-panel activity-empty">
            <span>Tus conexiones aparecerán aquí cuando inicies una sesión.</span>
          </div>
        )}
      </section>
    </div>
  )
}
