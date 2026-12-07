'use client'

import { useCallback, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Device, SharedDevicePermission } from '@/types/domain'
import { useAppContext } from '@/components/providers/AppProviders'
import { useRemoteData } from '@/hooks/useRemoteData'
import { deviceAccessService } from '@/services'
import type { JRemoteDeviceAccessDto } from '@/types/domain'
import { formatDate } from '@/utils/format'
import { FeedbackPanel } from '@/components/ui/FeedbackPanel'
import { Icon } from '@/components/ui/Icon'
import { Skeleton } from '@/components/ui/Skeleton'

interface DeviceAccessManagerProps {
  device: Device
  onClose: () => void
}

function toLocalDateTime(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function expiryFromForm(value: FormDataEntryValue | null): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
    throw new Error('La fecha de expiración debe estar en el futuro.')
  }
  return date.toISOString()
}

function permissionFromForm(value: FormDataEntryValue | null): SharedDevicePermission {
  if (value === 'VIEW' || value === 'CONTROL' || value === 'ADMIN') return value
  throw new Error('Selecciona un permiso válido.')
}

function permissionOptions(access?: JRemoteDeviceAccessDto, isOwner = false): SharedDevicePermission[] {
  const options: SharedDevicePermission[] = ['VIEW', 'CONTROL']
  if (isOwner || access?.permission === 'ADMIN') options.push('ADMIN')
  return options
}

export function DeviceAccessManager({ device, onClose }: DeviceAccessManagerProps): React.JSX.Element {
  const { toast } = useAppContext()
  const loadAccess = useCallback(() => deviceAccessService.list(device.id), [device.id])
  const { data, error, loading, reload } = useRemoteData(loadAccess, true, device.id)
  const [busy, setBusy] = useState(false)
  const requestInFlight = useRef(false)
  const isOwner = device.permission === 'OWNER'

  const share = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const rawUserId = String(formData.get('userId') ?? '').trim()
    const userId = Number(rawUserId)
    if (!/^[1-9]\d*$/.test(rawUserId) || !Number.isSafeInteger(userId)) {
      toast('Introduce un identificador interno de usuario válido.', 'error')
      return
    }

    if (requestInFlight.current) return
    requestInFlight.current = true
    setBusy(true)
    try {
      const form = event.currentTarget
      await deviceAccessService.share(device.id, {
        userId,
        permission: permissionFromForm(formData.get('permission')),
        expiresAt: expiryFromForm(formData.get('expiresAt'))
      })
      form.reset()
      toast('Acceso compartido correctamente.', 'success')
      reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo compartir el dispositivo.', 'error')
    } finally {
      requestInFlight.current = false
      setBusy(false)
    }
  }

  const updateAccess = async (event: FormEvent<HTMLFormElement>, access: JRemoteDeviceAccessDto): Promise<void> => {
    event.preventDefault()
    if (access.accessId === null) return
    if (requestInFlight.current) return
    const formData = new FormData(event.currentTarget)
    requestInFlight.current = true
    setBusy(true)
    try {
      await deviceAccessService.update(device.id, access.accessId, {
        permission: permissionFromForm(formData.get('permission')),
        expiresAt: expiryFromForm(formData.get('expiresAt'))
      })
      toast('Permiso actualizado.', 'success')
      reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo actualizar el permiso.', 'error')
    } finally {
      requestInFlight.current = false
      setBusy(false)
    }
  }

  const revoke = async (access: JRemoteDeviceAccessDto): Promise<void> => {
    if (access.accessId === null || !window.confirm(`¿Revocar el acceso del usuario ${access.userId}?`)) return
    if (requestInFlight.current) return
    requestInFlight.current = true
    setBusy(true)
    try {
      await deviceAccessService.revoke(device.id, access.accessId)
      toast('Acceso revocado.', 'success')
      reload()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo revocar el acceso.', 'error')
    } finally {
      requestInFlight.current = false
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <section className="dialog access-dialog" role="dialog" aria-modal="true" aria-labelledby="access-dialog-title">
        <button className="icon-button dialog-close" onClick={() => !busy && onClose()} aria-label="Cerrar diálogo">
          <Icon name="close" />
        </button>
        <div className="dialog-icon"><Icon name="user" size={19} /></div>
        <span className="eyebrow">ACCESO COMPARTIDO</span>
        <h2 id="access-dialog-title">Permisos de {device.name}</h2>
        <p className="dialog-description">El propietario siempre conserva acceso. El identificador solicitado es el ID interno de la cuenta.</p>

        {loading ? <Skeleton rows={2} /> : error ? (
          <FeedbackPanel message={error} onRetry={reload} />
        ) : (
          <div className="access-list">
            {(data ?? []).map((access) => (
              <div className="access-row" key={access.accessId ?? `owner-${access.userId}`}>
                <div className="access-user">
                  <strong>{access.owner ? 'Propietario' : `Usuario ${access.userId}`}</strong>
                  <span>{access.owner ? 'Acceso implícito' : `Concedido ${formatDate(access.grantedAt)}`}</span>
                  {access.expiresAt && <span>Expira {formatDate(access.expiresAt)}</span>}
                </div>
                {!access.owner && access.accessId !== null && (isOwner || access.permission !== 'ADMIN') && (
                  <form className="access-controls" onSubmit={(event) => void updateAccess(event, access)}>
                    <label className="sr-only" htmlFor={`permission-${access.accessId}`}>Permiso del usuario {access.userId}</label>
                    <select id={`permission-${access.accessId}`} name="permission" className="text-input" defaultValue={access.permission} disabled={busy}>
                      {permissionOptions(access, isOwner).map((permission) => <option key={permission} value={permission}>{permission}</option>)}
                    </select>
                    <label className="sr-only" htmlFor={`expiry-${access.accessId}`}>Expiración del acceso</label>
                    <input id={`expiry-${access.accessId}`} name="expiresAt" className="text-input" type="datetime-local" defaultValue={toLocalDateTime(access.expiresAt)} disabled={busy} />
                    <button className="button button-secondary button-small" disabled={busy}>Guardar</button>
                    <button type="button" className="button button-danger button-small" onClick={() => void revoke(access)} disabled={busy}>Revocar</button>
                  </form>
                )}
                {!access.owner && access.accessId !== null && !isOwner && access.permission === 'ADMIN' && (
                  <div className="access-controls">
                    <span className="access-current-permission">ADMIN</span>
                    <button type="button" className="button button-danger button-small" onClick={() => void revoke(access)} disabled={busy}>Revocar</button>
                  </div>
                )}
              </div>
            ))}
            {!data?.length && <p className="dialog-description">No hay permisos compartidos vigentes.</p>}
          </div>
        )}

        <form className="access-share-form" onSubmit={(event) => void share(event)}>
          <strong>Compartir con un usuario</strong>
          <label className="field-label" htmlFor="access-user-id">ID interno del usuario destinatario</label>
          <input id="access-user-id" name="userId" className="text-input" type="number" min="1" step="1" required disabled={busy} />
          <label className="field-label" htmlFor="new-access-permission">Permiso</label>
          <select id="new-access-permission" name="permission" className="text-input" defaultValue="VIEW" disabled={busy}>
            {permissionOptions(undefined, isOwner).map((permission) => <option key={permission} value={permission}>{permission}</option>)}
          </select>
          <label className="field-label" htmlFor="new-access-expiry">Expira (opcional)</label>
          <input id="new-access-expiry" name="expiresAt" className="text-input" type="datetime-local" disabled={busy} />
          <div className="dialog-actions">
            <button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>Cerrar</button>
            <button className="button button-primary" disabled={busy}>{busy ? 'Guardando…' : 'Compartir dispositivo'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}
