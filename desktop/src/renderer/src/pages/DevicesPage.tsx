import { useMemo, useState } from 'react'
import type { Device } from '../types'
import { DeviceCard } from '../components/DeviceCard'
import { Icon } from '../components/Icon'

interface DevicesPageProps {
  devices: Device[]
  loading: boolean
  onConnect: (device: Device) => void
  onToggleFavorite: (id: string) => void
  onAddDevice: () => void
}

export function DevicesPage({
  devices,
  loading,
  onConnect,
  onToggleFavorite,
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
        {filtered.length} {filtered.length === 1 ? 'dispositivo' : 'dispositivos'}{' '}
        <span className="demo-tag">DATOS DEMO</span>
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
          Estos dispositivos son ejemplos locales. El registro real se habilitará al integrar el
          backend de JRemote.
        </span>
      </div>
    </div>
  )
}
