import { useMemo, useState } from 'react'
import type { Device, LanDevice, LanHost, LocalDeviceInfo } from '../types'
import { DeviceCard } from '../components/DeviceCard'
import { Icon } from '../components/Icon'
import { isCurrentDevice } from '../services/deviceIdentity'

interface DevicesPageProps {
  devices: Device[]
  lanDevices: LanDevice[]
  lanHosts: LanHost[]
  localDevice: LocalDeviceInfo | null
  localNetworkAvailable: boolean
  loading: boolean
  onConnect: (device: Device) => void
  onToggleFavorite: (id: string) => void
  onCopyDiagnostic: (device: Device) => void
  onAddDevice: () => void
}

export function DevicesPage({
  devices,
  lanDevices,
  lanHosts,
  localDevice,
  localNetworkAvailable,
  loading,
  onConnect,
  onToggleFavorite,
  onCopyDiagnostic,
  onAddDevice
}: DevicesPageProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'online' | 'offline'>('all')
  const filtered = useMemo(
    () =>
      devices.filter((device) => {
        const matchesText = `${device.name} ${device.id} ${device.operatingSystem}`
          .toLowerCase()
          .includes(query.toLowerCase())
        return (
          matchesText &&
          (filter === 'all' ||
            (filter === 'online' ? device.status === 'online' : device.status === 'offline'))
        )
      }),
    [devices, filter, query]
  )
  const visibleLanHosts = useMemo(() => {
    const announcedIps = new Set(lanDevices.map((device) => device.ipAddress))
    return lanHosts.filter((host) => !announcedIps.has(host.ipAddress))
  }, [lanDevices, lanHosts])

  return (
    <div className="page-content subpage">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow">TU ESPACIO</div>
          <h1>Dispositivos</h1>
          <p className="page-subtitle">Administra tus equipos y accede a ellos de forma remota.</p>
        </div>
        <button className="button button-primary" onClick={onAddDevice}>
          <Icon name="plus" size={16} /> Añadir dispositivo
        </button>
      </div>
      <div className="list-toolbar">
        <div className="search-field">
          <Icon name="search" size={16} />
          <input
            placeholder="Buscar por nombre o ID…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Buscar dispositivos"
          />
        </div>
        <div className="filter-tabs" role="group" aria-label="Filtrar dispositivos">
          {(['all', 'online', 'offline'] as const).map((option) => (
            <button
              key={option}
              className={filter === option ? 'selected' : ''}
              onClick={() => setFilter(option)}
            >
              {option === 'all' ? 'Todos' : option === 'online' ? 'En línea' : 'Desconectados'}
            </button>
          ))}
        </div>
      </div>
      <div className="results-caption">
        {filtered.length} {filtered.length === 1 ? 'dispositivo' : 'dispositivos'}
      </div>
      {loading ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
          <div className="aspect-square animate-pulse rounded-2xl bg-[var(--surface-raised)]" />
          <div className="aspect-square animate-pulse rounded-2xl bg-[var(--surface-raised)]" />
        </div>
      ) : filtered.length ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              variant="square"
              localNetwork={
                isCurrentDevice(device, localDevice)
                  ? localNetworkAvailable
                  : isOnLocalNetwork(device, lanDevices)
              }
              onCopyDiagnostic={
                isCurrentDevice(device, localDevice) && device.status !== 'online'
                  ? () => onCopyDiagnostic(device)
                  : undefined
              }
              onConnect={onConnect}
              onToggleFavorite={onToggleFavorite}
            />
          ))}
        </div>
      ) : (
        <div className="empty-panel">
          <div className="empty-icon">
            <Icon name="search" size={20} />
          </div>
          <strong>No encontramos dispositivos</strong>
          <span>Prueba con otro término o cambia los filtros.</span>
        </div>
      )}
      <div className="notice-banner">
        <Icon name="shield" size={17} />
        <span>
          El descubrimiento es pasivo: muestra anuncios JRemote y equipos presentes en la caché de
          red local, sin sondear la subred. Ver un equipo no confirma que JRemote no esté instalado.
        </span>
      </div>
      <section className="content-section">
        <div className="section-heading">
          <div>
            <h2>Red local</h2>
            <p>Equipos JRemote detectados en esta red, sin depender del backend.</p>
          </div>
          <span className="demo-mode">
            <span
              className={`status-dot ${lanDevices.some((device) => device.status === 'online') ? 'success' : 'muted'}`}
            />
            {lanDevices.filter((device) => device.status === 'online').length} activos
          </span>
        </div>
        {lanDevices.length ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
            {lanDevices.map((device) => {
              const registeredDevice = findRegisteredDevice(device, devices)
              return (
                <DeviceCard
                  key={device.id}
                  variant="square"
                  localNetwork
                  wallpaperDeviceId={registeredDevice?.id}
                  connectLabel="Próximamente"
                  connectDisabled
                  details={device.ipAddress}
                  device={{
                    id: device.fingerprint,
                    name: device.name,
                    operatingSystem: device.operatingSystem,
                    osVersion: device.osVersion,
                    status: device.status === 'online' ? 'online' : 'offline',
                    lastSeen:
                      device.status === 'online' ? 'Activo en la red local' : 'Fuera de línea',
                    favorite: false
                  }}
                />
              )
            })}
          </div>
        ) : (
          <div className="empty-panel compact-empty">
            <div className="empty-icon">
              <Icon name="monitor" size={20} />
            </div>
            <strong>No hay otros equipos JRemote detectados</strong>
            <span>El descubrimiento requiere que ambos equipos estén en la misma red local.</span>
          </div>
        )}
      </section>
      <section className="content-section">
        <div className="section-heading">
          <div>
            <h2>Otros equipos detectados</h2>
            <p>Equipos vistos en la caché local de red que no anunciaron JRemote.</p>
          </div>
          <span className="demo-mode">
            <span className={`status-dot ${visibleLanHosts.length ? 'warning' : 'muted'}`} />
            {visibleLanHosts.length} detectados
          </span>
        </div>
        {visibleLanHosts.length ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
            {visibleLanHosts.map((host) => (
              <DeviceCard
                key={host.id}
                variant="square"
                localNetwork
                showWallpaper={false}
                details={`MAC ${host.macAddress}`}
                idLabel={host.ipAddress}
                statusLabel="JRemote no detectado"
                tag="SIN ANUNCIO JREMOTE"
                device={{
                  id: host.ipAddress,
                  name: `Equipo ${host.ipAddress}`,
                  operatingSystem: 'Unknown',
                  status: 'busy',
                  lastSeen: 'Encontrado en la caché de red local',
                  favorite: false
                }}
              />
            ))}
          </div>
        ) : (
          <div className="empty-panel compact-empty">
            <div className="empty-icon">
              <Icon name="wifi" size={20} />
            </div>
            <strong>No hay otros equipos en la caché local</strong>
            <span>El sistema solo puede mostrar equipos que ya haya visto en la red.</span>
          </div>
        )}
      </section>
    </div>
  )
}

function isOnLocalNetwork(device: Device, lanDevices: LanDevice[]): boolean {
  return lanDevices.some(
    (lanDevice) => lanDevice.status === 'online' && matchesLanDevice(device, lanDevice)
  )
}

function findRegisteredDevice(lanDevice: LanDevice, devices: Device[]): Device | undefined {
  return devices.find((device) => matchesLanDevice(device, lanDevice))
}

function matchesLanDevice(device: Device, lanDevice: LanDevice): boolean {
  if (lanDevice.registeredDeviceId) {
    return device.id.toLowerCase() === lanDevice.registeredDeviceId.toLowerCase()
  }
  if (lanDevice.protocolVersion >= 3) return false
  const lanName = normalizeDeviceName(lanDevice.name)
  return [device.hostname, device.name].some(
    (name) => name && normalizeDeviceName(name) === lanName
  )
}

function normalizeDeviceName(name: string): string {
  return name.trim().toLocaleLowerCase()
}
