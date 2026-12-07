'use client'

import { useCallback, useRef } from 'react'
import { useAppContext } from '@/components/providers/AppProviders'
import { EmptyState } from '@/components/ui/EmptyState'
import { FeedbackPanel } from '@/components/ui/FeedbackPanel'
import { Icon } from '@/components/ui/Icon'
import { PageHeading } from '@/components/ui/PageHeading'
import { Skeleton } from '@/components/ui/Skeleton'
import { backendCapabilities, transfersService } from '@/services'
import { useRemoteData } from '@/hooks/useRemoteData'
import { formatBytes } from '@/utils/format'

export function TransferCenter(): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const loadTransfers = useCallback(() => transfersService.list(), [])
  const { data, error, loading, reload } = useRemoteData(loadTransfers, backendCapabilities.transferHistory)
  const { toast } = useAppContext()

  const selectedFile = (file: File | undefined): void => {
    if (!file) return
    toast(`«${file.name}» está seleccionado, pero no se ha enviado. El canal WebRTC aún no está integrado.`, 'info')
    if (inputRef.current) inputRef.current.value = ''
  }

  return (
    <div className="page-content subpage">
      <PageHeading
        eyebrow="SESIÓN REMOTA"
        title="Transferencias"
        description="Consulta el historial de archivos transferidos entre dispositivos."
        action={
          <>
            <input ref={inputRef} className="sr-only" type="file" multiple onChange={(event) => selectedFile(event.target.files?.[0])} />
            <button className="button button-primary" onClick={() => inputRef.current?.click()}><Icon name="upload" size={16} /> Elegir archivos</button>
          </>
        }
      />
      <div className="transfer-intro panel">
        <span className="section-icon"><Icon name="transfer" size={19} /></span>
        <div><strong>Canal de datos WebRTC pendiente</strong><p>Elegir archivos no los sube. Hace falta una sesión autorizada y un DataChannel activo.</p></div>
        <span className="status-pill pending"><span className="status-dot muted" /> No conectado</span>
      </div>
      <div className="list-toolbar transfer-toolbar">
        <span className="section-label">Historial de transferencias</span>
        <span className="muted-copy">Informes del servidor</span>
      </div>
      {!backendCapabilities.transferHistory ? (
        <EmptyState icon="transfer" title="Historial pendiente" description="Quarkus todavía no ofrece endpoints de transferencia. La selección de un archivo no lo sube ni lo comparte." />
      ) : loading ? <Skeleton rows={3} /> : error ? (
        <FeedbackPanel message={error} onRetry={reload} />
      ) : data?.length ? (
        <div className="transfer-table panel">
          <div className="transfer-head"><span>Archivo</span><span>Dirección</span><span>Tamaño</span><span>Estado</span><span>Progreso</span></div>
          {data.map((transfer) => {
            const progress = transfer.sizeBytes === 0 ? 0 : Math.min(100, Math.round(transfer.transferredBytes / transfer.sizeBytes * 100))
            return (
              <div className="transfer-row" key={transfer.id}>
                <span className="transfer-file"><Icon name="file" size={16} />{transfer.fileName}</span>
                <span>{transfer.direction === 'upload' ? 'Enviado' : 'Recibido'}</span>
                <span>{formatBytes(transfer.sizeBytes)}</span>
                <span className={`transfer-status transfer-${transfer.status}`}>{transfer.status}</span>
                <span className="progress-cell"><span className="progress-track"><i style={{ width: `${progress}%` }} /></span><small>{progress}%</small></span>
              </div>
            )
          })}
        </div>
      ) : (
        <EmptyState icon="transfer" title="Sin transferencias" description="El historial se mostrará cuando el backend y el canal de datos estén disponibles." />
      )}
      <div className="transfer-future">Transporte previsto: <code>WebRTC DataChannel</code> · El contenido del archivo no pasa por la API REST.</div>
    </div>
  )
}
