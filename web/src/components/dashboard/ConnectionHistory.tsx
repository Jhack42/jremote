'use client'

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { backendCapabilities, connectionsService } from '@/services'
import { useRemoteData } from '@/hooks/useRemoteData'
import { useAppContext } from '@/components/providers/AppProviders'
import { EmptyState } from '@/components/ui/EmptyState'
import { FeedbackPanel } from '@/components/ui/FeedbackPanel'
import { Icon } from '@/components/ui/Icon'
import { PageHeading } from '@/components/ui/PageHeading'
import { Skeleton } from '@/components/ui/Skeleton'
import { formatDate, formatDuration } from '@/utils/format'

export function ConnectionHistory(): React.JSX.Element {
  const loadConnections = useCallback(() => connectionsService.listRecent(), [])
  const { data, error, loading, reload } = useRemoteData(loadConnections, backendCapabilities.remoteSessions)
  const { toast } = useAppContext()
  const router = useRouter()

  const reconnect = async (deviceId: string): Promise<void> => {
    if (!backendCapabilities.remoteSessions) {
      toast('El backend Quarkus aún no implementa sesiones remotas.', 'info')
      return
    }
    try {
      const session = await connectionsService.start(deviceId)
      toast('Solicitud aceptada. La transmisión espera la integración WebRTC.', 'info')
      router.push(`/connect/${encodeURIComponent(deviceId)}?sessionId=${encodeURIComponent(session.id)}`)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo iniciar la conexión.', 'error')
    }
  }

  return (
    <div className="page-content subpage">
      <PageHeading eyebrow="HISTORIAL" title="Conexiones recientes" description="Sesiones reportadas por el backend JRemote." />
      {!backendCapabilities.remoteSessions ? (
        <EmptyState icon="clock" title="Historial pendiente" description="El backend actual no expone endpoints para sesiones remotas ni su historial." />
      ) : loading ? <Skeleton rows={4} /> : error ? (
        <FeedbackPanel message={error} onRetry={reload} />
      ) : data?.length ? (
        <div className="history-table panel">
          <div className="history-head"><span>Dispositivo remoto</span><span>Origen</span><span>Fecha</span><span>Duración</span><span>Resultado</span><span /></div>
          {data.map((connection) => (
            <div className="history-row" key={connection.id}>
              <span className="history-device"><span className="activity-device-icon"><Icon name="monitor" size={16} /></span><span><strong>{connection.destinationDeviceName}</strong><small>ID {connection.destinationDeviceId}</small></span></span>
              <span>{connection.sourceDeviceName}</span>
              <span>{formatDate(connection.startedAt)}</span>
              <span>{formatDuration(connection.durationSeconds)}</span>
              <span className={`connection-result result-${connection.status}`}>{connection.status}</span>
              <button className="icon-button" disabled={connection.status !== 'connected'} title="Conectar de nuevo" aria-label={`Conectar a ${connection.destinationDeviceName}`} onClick={() => void reconnect(connection.destinationDeviceId)}><Icon name="arrow" size={15} /></button>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState icon="clock" title="Sin conexiones recientes" description="Cuando el backend registre sesiones, aparecerán aquí con su resultado y duración." />
      )}
      <div className="notice-banner"><Icon name="shield" size={16} /><span>El historial se obtiene exclusivamente del backend; no se generan sesiones de ejemplo.</span></div>
    </div>
  )
}
