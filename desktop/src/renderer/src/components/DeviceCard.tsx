import type { Device } from '../types'
import { DeviceOsVisual } from './DeviceOsVisual'
import { Icon } from './Icon'

interface DeviceCardProps {
  device: Device
  wallpaperDeviceId?: string
  wallpaperOverride?: string | null
  variant?: 'list' | 'square'
  localNetwork?: boolean
  showWallpaper?: boolean
  details?: string
  connectLabel?: string
  connectDisabled?: boolean
  idLabel?: string
  statusLabel?: string
  tag?: string
  copyConfirmed?: boolean
  onCopyDiagnostic?: () => void
  onCopyId?: () => void
  onConnect?: (device: Device) => void
  onToggleFavorite?: (id: string) => void
}

export function DeviceCard({
  device,
  wallpaperDeviceId,
  wallpaperOverride,
  variant = 'list',
  localNetwork = false,
  showWallpaper = true,
  details,
  connectLabel = 'Conectar',
  connectDisabled = false,
  idLabel,
  statusLabel,
  tag,
  copyConfirmed = false,
  onCopyDiagnostic,
  onCopyId,
  onConnect,
  onToggleFavorite
}: DeviceCardProps): React.JSX.Element {
  if (variant === 'square') {
    return (
      <article className="group flex aspect-square min-w-0 flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-[var(--line-strong)] hover:shadow-xl">
        <div className="relative min-h-0 flex-[1.15] overflow-hidden bg-[var(--surface-raised)]">
          <DeviceOsVisual
            device={device}
            wallpaperDeviceId={wallpaperDeviceId}
            wallpaperOverride={wallpaperOverride}
            showWallpaper={showWallpaper}
            variant="cover"
          />
          <div className="absolute left-3 top-3 flex items-center gap-2">
            {onToggleFavorite && (
              <button
                className={`grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-black/55 text-white/85 shadow-lg backdrop-blur transition hover:bg-black/75 ${
                  device.favorite ? 'text-amber-300' : ''
                }`}
                type="button"
                title={device.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
                aria-label={device.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
                onClick={() => onToggleFavorite(device.id)}
              >
                <Icon name="star" size={15} />
              </button>
            )}
            {onCopyDiagnostic && (
              <button
                className="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-black/55 text-white/85 shadow-lg backdrop-blur transition hover:bg-black/75"
                type="button"
                title={`Copiar diagnóstico de ${device.name}`}
                aria-label={`Copiar diagnóstico de ${device.name}`}
                onClick={onCopyDiagnostic}
              >
                <Icon name="copy" size={14} />
              </button>
            )}
            {onCopyId && (
              <button
                className="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-black/55 text-white/85 shadow-lg backdrop-blur transition hover:bg-black/75"
                type="button"
                title={copyConfirmed ? 'ID copiado' : 'Copiar ID de este equipo'}
                aria-label={copyConfirmed ? 'ID copiado' : 'Copiar ID de este equipo'}
                onClick={onCopyId}
              >
                <Icon name={copyConfirmed ? 'check' : 'copy'} size={14} />
              </button>
            )}
            {tag && (
              <span className="rounded-full border border-white/15 bg-black/55 px-2.5 py-1 text-[9px] font-semibold tracking-wide text-white/90 shadow-lg backdrop-blur">
                {tag}
              </span>
            )}
          </div>
          {localNetwork && (
            <span
              className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-full border border-emerald-300/30 bg-black/60 text-emerald-300 shadow-lg backdrop-blur"
              title="Equipo detectado en la red local"
              aria-label="Equipo detectado en la red local"
              role="img"
            >
              <Icon name="wifi" size={16} />
            </span>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col justify-between gap-2 p-3">
          <div className="min-w-0 space-y-1">
            <h3
              className="truncate text-[12px] font-semibold text-[var(--text)]"
              title={device.name}
            >
              {device.name}
            </h3>
            <p
              className="truncate font-mono text-[10px] text-[var(--text-secondary)]"
              title={`ID ${idLabel ?? device.id}`}
            >
              ID {(idLabel ?? device.id).slice(0, 12)}
            </p>
            <p
              className="truncate text-[10px] text-[var(--text-muted)]"
              title={device.osVersion ?? device.operatingSystem}
            >
              {device.osVersion ?? device.operatingSystem}
            </p>
            {details && (
              <p className="truncate text-[9px] text-[var(--text-muted)]" title={details}>
                {details}
              </p>
            )}
          </div>
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className={`h-2 w-2 flex-none rounded-full ${
                  device.status === 'online'
                    ? 'bg-emerald-400'
                    : device.status === 'busy'
                      ? 'bg-amber-400'
                      : 'bg-zinc-500'
                }`}
              />
              <span
                className="truncate text-[10px] text-[var(--text-secondary)]"
                title={device.lastSeen}
              >
                {statusLabel ??
                  (device.status === 'online'
                    ? 'En línea'
                    : device.status === 'busy'
                      ? 'Ocupado'
                      : 'Desconectado')}
              </span>
            </div>
            {(onConnect || connectDisabled) && (
              <button
                className="inline-flex flex-none items-center gap-1 rounded-lg bg-[var(--accent)] px-2 py-1.5 text-[10px] font-semibold text-[var(--accent-ink)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
                type="button"
                disabled={connectDisabled || device.status !== 'online'}
                onClick={() => onConnect?.(device)}
              >
                {connectLabel}
                <Icon name="arrow" size={12} />
              </button>
            )}
          </div>
        </div>
      </article>
    )
  }

  return (
    <article className="device-card">
      <DeviceOsVisual device={device} />
      <div className="device-copy">
        <div className="device-name-row">
          <h3>{device.name}</h3>
          {device.demo && <span className="mini-demo">DEMO</span>}
        </div>
        <p>
          {device.osVersion ?? device.operatingSystem} <span className="separator-dot">·</span>{' '}
          {device.id}
        </p>
        <div className="device-status-line">
          <span
            className={`status-dot ${device.status === 'online' ? 'success' : device.status === 'busy' ? 'warning' : 'muted'}`}
          />
          <span>{device.lastSeen}</span>
        </div>
        {onCopyDiagnostic && (
          <button
            className="text-button device-diagnostic-copy"
            type="button"
            onClick={onCopyDiagnostic}
            aria-label={`Copiar diagnóstico de ${device.name}`}
          >
            <Icon name="copy" size={13} /> Copiar diagnóstico
          </button>
        )}
      </div>
      <button
        className={`icon-button favorite-button ${device.favorite ? 'is-favorite' : ''}`}
        title={device.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
        aria-label={device.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
        onClick={() => onToggleFavorite?.(device.id)}
      >
        <Icon name="star" size={17} />
      </button>
      <button
        className="button button-secondary device-connect"
        disabled={device.status !== 'online'}
        onClick={() => onConnect?.(device)}
      >
        Conectar <Icon name="arrow" size={15} />
      </button>
    </article>
  )
}
