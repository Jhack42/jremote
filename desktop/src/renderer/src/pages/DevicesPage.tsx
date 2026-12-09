import { useMemo, useState } from 'react'
import type { Device, LanDevice, LocalDeviceInfo } from '../types'
import { DeviceCard } from '../components/DeviceCard'
import { DeviceOsIcon } from '../components/DeviceOsIcon'
import { Icon } from '../components/Icon'

interface DevicesPageProps {
  devices: Device[]
  lanDevices: LanDevice[]
  localDevice: LocalDeviceInfo | null
  loading: boolean
  onConnect: (device: Device) => void
  onToggleFavorite: (id: string) => void
  onCopyDiagnostic: (device: Device) => void
  onAddDevice: () => void
}

export function DevicesPage({
  devices,
  lanDevices,
  localDevice,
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
        <div className="device-list">
          <div className="skeleton device-skeleton" />
          <div className="skeleton device-skeleton" />
        </div>
      ) : filtered.length ? (
        <div className="device-list">
          {filtered.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              onCopyDiagnostic={
                isLocalDevice(device, localDevice) && device.status !== 'online'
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
          Los equipos LAN se detectan sin iniciar sesión. La conexión directa requiere autorización
          explícita y aún no está habilitada.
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
          <div className="device-list">
            {lanDevices.map((device) => (
              <article className="device-card" key={device.id}>
                <DeviceOsIcon
                  operatingSystem={device.operatingSystem}
                  name={device.name}
                  osVersion={device.osVersion}
                />
                <div className="device-copy">
                  <div className="device-name-row">
                    <h3>{device.name}</h3>
                    <span className="mini-demo">LAN</span>
                  </div>
                  <p>
                    {device.osVersion ?? device.operatingSystem}{' '}
                    <span className="separator-dot">·</span>{' '}
                    {device.ipAddress}
                  </p>
                  <div className="device-status-line">
                    <span
                      className={`status-dot ${device.status === 'online' ? 'success' : 'muted'}`}
                    />
                    <span>
                      {device.status === 'online' ? 'Activo en la red local' : 'Fuera de línea'}
                    </span>
                    <span className="separator-dot">·</span>
                    <span>ID {device.fingerprint.slice(0, 12)}</span>
                  </div>
                </div>
                <button
                  className="button button-secondary device-connect"
                  disabled
                  title="La conexión LAN aún no está habilitada"
                >
                  Próximamente
                </button>
              </article>
            ))}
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
    </div>
  )
}

function isLocalDevice(device: Device, localDevice: LocalDeviceInfo | null): boolean {
  if (!localDevice || device.operatingSystem !== localDevice.operatingSystem) return false
  const localHostname = localDevice.name.trim().toLocaleLowerCase()
  const backendHostname = device.hostname?.trim().toLocaleLowerCase()
  const backendName = device.name.trim().toLocaleLowerCase()
  return backendHostname ? backendHostname === localHostname : backendName === localHostname
}
