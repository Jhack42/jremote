'use client'

import Link from 'next/link'
import { useCallback, useRef, useState } from 'react'
import { devicesService, connectionsService, favoritesService } from '@/services'
import { useRemoteData } from '@/hooks/useRemoteData'
import { DeviceCard } from '@/components/dashboard/DeviceCard'
import { QuickConnect } from '@/components/dashboard/QuickConnect'
import { EmptyState } from '@/components/ui/EmptyState'
import { FeedbackPanel } from '@/components/ui/FeedbackPanel'
import { Icon } from '@/components/ui/Icon'
import { Skeleton } from '@/components/ui/Skeleton'
import { formatDate } from '@/utils/format'
import { useAppContext } from '@/components/providers/AppProviders'
import { backendCapabilities } from '@/services'

export function HomeDashboard(): React.JSX.Element {
  const { user, authReady, toast } = useAppContext()
  const loadDevices = useCallback(() => devicesService.list(), [])
  const loadRecent = useCallback(() => connectionsService.listRecent(), [])
  const devices = useRemoteData(loadDevices, Boolean(user) && backendCapabilities.devices, user?.id ?? null)
  const recent = useRemoteData(loadRecent, Boolean(user) && backendCapabilities.remoteSessions, user?.id ?? null)
  const favoriteRequests = useRef(new Set<string>())
  const [pendingFavorites, setPendingFavorites] = useState<ReadonlySet<string>>(new Set())
  const deviceList = devices.data ?? []

  const toggleFavorite = async (deviceId: string, favorite: boolean): Promise<void> => {
    if (favoriteRequests.current.has(deviceId)) return
    favoriteRequests.current.add(deviceId)
    setPendingFavorites(new Set(favoriteRequests.current))
    try {
      await favoritesService.setFavorite(deviceId, !favorite)
      toast(favorite ? 'Dispositivo quitado de favoritos.' : 'Dispositivo añadido a favoritos.', 'success')
      devices.reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo actualizar el favorito.', 'error')
    } finally {
      favoriteRequests.current.delete(deviceId)
      setPendingFavorites(new Set(favoriteRequests.current))
    }
  }

  return (
    <div className="page-content home-page">
      <div className="welcome-row">
        <div>
          <div className="eyebrow">JREMOTE · ESPACIO DE TRABAJO</div>
          <h1>Tu espacio de trabajo<span className="title-period">.</span></h1>
          <p className="page-subtitle">Accede a tus dispositivos remotos desde cualquier lugar.</p>
        </div>
        <span className="welcome-note"><Icon name="shield" size={15} /> Acceso privado y seguro</span>
      </div>

      <QuickConnect />

      <div className="summary-grid">
        <article className="summary-card">
          <span className="summary-icon"><Icon name="monitor" size={17} /></span>
          <span className="summary-label">Dispositivos</span>
          <strong>{!backendCapabilities.devices ? 'Pendiente' : devices.loading ? '—' : devices.data ? deviceList.length : '—'}</strong>
          <span className="summary-footnote">{!backendCapabilities.devices ? 'API no disponible' : devices.data ? `${deviceList.filter((item) => item.status === 'online').length} en línea` : 'Sin datos del servidor'}</span>
        </article>
        <article className="summary-card">
          <span className="summary-icon"><Icon name="clock" size={17} /></span>
          <span className="summary-label">Sesiones recientes</span>
          <strong>{!backendCapabilities.remoteSessions ? 'Pendiente' : recent.loading ? '—' : recent.data ? recent.data.length : '—'}</strong>
          <span className="summary-footnote">{!backendCapabilities.remoteSessions ? 'API de sesiones no implementada' : recent.data ? 'Historial del servidor' : 'Sin datos del servidor'}</span>
        </article>
        <article className="summary-card summary-server">
          <span className="summary-icon"><Icon name="server" size={17} /></span>
          <span className="summary-label">Backend JRemote</span>
          <strong>{process.env.NEXT_PUBLIC_API_URL ? 'Configurado' : 'Pendiente'}</strong>
          <span className="summary-footnote">Estado de disponibilidad sin verificar</span>
        </article>
      </div>

      <section className="content-section">
        <div className="section-heading">
          <div><h2>Mis dispositivos</h2><p>Equipos registrados en tu cuenta</p></div>
          <Link className="text-button" href="/devices">Ver todos <Icon name="chevron" size={14} /></Link>
        </div>
        {!authReady ? <Skeleton rows={2} /> : !user ? (
          <EmptyState icon="lock" title="Inicia sesión para ver tus equipos" description="El listado es privado y sólo se solicita después de autenticarte con el backend." action={<Link className="button button-secondary" href="/login">Iniciar sesión <Icon name="arrow" size={14} /></Link>} />
        ) : !backendCapabilities.devices ? (
          <EmptyState icon="monitor" title="Gestión de dispositivos no disponible" description="No se pudo habilitar la API de dispositivos." />
        ) : devices.loading ? <Skeleton rows={2} /> : devices.error ? (
          <FeedbackPanel message={devices.error} onRetry={devices.reload} />
        ) : deviceList.length ? (
          <div className="device-list compact-device-list">
            {deviceList.slice(0, 3).map((device) => (
              <DeviceCard
                key={device.id}
                device={device}
                favoritePending={pendingFavorites.has(device.id)}
                onFavorite={(item) => void toggleFavorite(item.id, item.favorite)}
              />
            ))}
          </div>
        ) : (
          <EmptyState
            icon="monitor"
            title="Aún no tienes dispositivos"
            description="Cuando registres equipos con el servicio JRemote, aparecerán aquí."
            action={<Link className="button button-secondary" href="/devices">Ver dispositivos <Icon name="arrow" size={14} /></Link>}
          />
        )}
      </section>

      <section className="content-section recent-section">
        <div className="section-heading">
          <div><h2>Actividad reciente</h2><p>Historial de sesiones reportadas por el servidor</p></div>
          <Link className="text-button" href="/recent">Ver historial <Icon name="chevron" size={14} /></Link>
        </div>
        {!authReady ? (
          <div className="activity-empty panel"><span className="spinner" /><span>Comprobando tu sesión…</span></div>
        ) : !user ? (
          <div className="activity-empty panel"><Icon name="lock" size={17} /><span>El historial requiere una sesión autenticada.</span></div>
        ) : !backendCapabilities.remoteSessions ? (
          <div className="activity-empty panel"><Icon name="clock" size={17} /><span>El backend aún no expone endpoints de sesiones ni historial.</span></div>
        ) : recent.loading ? <Skeleton rows={2} /> : recent.error ? (
          <FeedbackPanel message={recent.error} onRetry={recent.reload} />
        ) : recent.data?.length ? (
          <div className="activity-list panel">
            {recent.data.slice(0, 4).map((connection) => (
              <div className="activity-row" key={connection.id}>
                <span className="activity-device-icon"><Icon name="monitor" size={16} /></span>
                <span className="activity-copy"><strong>{connection.destinationDeviceName}</strong><span>ID {connection.destinationDeviceId}</span></span>
                <span className="activity-type"><span className={`status-dot ${connection.status === 'connected' ? 'success' : 'muted'}`} />{connection.status}</span>
                <span className="activity-time">{formatDate(connection.startedAt)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="activity-empty panel"><Icon name="clock" size={17} /><span>No hay conexiones registradas en el historial del servidor.</span></div>
        )}
      </section>
    </div>
  )
}
