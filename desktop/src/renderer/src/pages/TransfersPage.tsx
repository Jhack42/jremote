import { useState } from 'react'
import { Icon } from '../components/Icon'

interface TransfersPageProps {
  onPending: (feature: string) => void
}

export function TransfersPage({ onPending }: TransfersPageProps): React.JSX.Element {
  const [tab, setTab] = useState<'all' | 'sent' | 'received'>('all')
  return (
    <div className="page-content subpage">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow">SESIÓN REMOTA</div>
          <h1>Transferencias</h1>
          <p className="page-subtitle">Envía y recibe archivos entre tus dispositivos.</p>
        </div>
        <button
          className="button button-primary"
          onClick={() => onPending('Transferencia de archivos')}
        >
          <Icon name="upload" size={16} /> Enviar archivos
        </button>
      </div>
      <div className="transfer-intro panel">
        <div className="section-icon">
          <Icon name="transfer" size={19} />
        </div>
        <div>
          <strong>Transferencias preparadas para DataChannel</strong>
          <p>
            La transferencia requiere una sesión WebRTC con un dispositivo remoto. Todavía no hay un
            canal de datos conectado.
          </p>
        </div>
        <span className="status-pill pending">
          <span className="status-dot muted" /> Sin conexión
        </span>
      </div>
      <div className="list-toolbar transfer-toolbar">
        <div className="filter-tabs" role="tablist" aria-label="Tipo de transferencia">
          {(['all', 'sent', 'received'] as const).map((option) => (
            <button
              role="tab"
              aria-selected={tab === option}
              key={option}
              className={tab === option ? 'selected' : ''}
              onClick={() => setTab(option)}
            >
              {option === 'all' ? 'Todas' : option === 'sent' ? 'Enviadas' : 'Recibidas'}
            </button>
          ))}
        </div>
        <span className="muted-copy">Historial de transferencias</span>
      </div>
      <div className="transfer-empty panel">
        <div className="transfer-empty-art">
          <div className="file-shape">
            <Icon name="upload" size={21} />
          </div>
          <div className="file-path">
            <span />
            <span />
            <span />
          </div>
        </div>
        <h2>Aún no hay transferencias</h2>
        <p>
          Cuando inicies una transferencia, podrás seguir su progreso, velocidad y estado desde
          aquí.
        </p>
        <button
          className="button button-secondary"
          onClick={() => onPending('Transferencia de archivos')}
        >
          <Icon name="transfer" size={16} /> Cómo funciona
        </button>
        <div className="transfer-future">
          Canal previsto: <code>WebRTC DataChannel</code>
        </div>
      </div>
    </div>
  )
}
