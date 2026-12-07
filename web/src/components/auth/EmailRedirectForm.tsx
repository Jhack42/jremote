'use client'

import { useCallback, useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { authService } from '@/services'
import { Icon } from '@/components/ui/Icon'
import { useRemoteData } from '@/hooks/useRemoteData'

interface EmailRedirectFormProps {
  type: string | null
  token: string | null
}

export function EmailRedirectForm({ type, token }: EmailRedirectFormProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const checkResetToken = useCallback(
    () => authService.isPasswordResetTokenValid(token ?? ''),
    [token]
  )
  const resetToken = useRemoteData(checkResetToken, type === 'reset-password' && Boolean(token))

  const verifyEmail = async (): Promise<void> => {
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      setNotice(await authService.verifyEmail(token))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo verificar el correo.')
    } finally {
      setBusy(false)
    }
  }

  const resetPassword = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!token) return
    setBusy(true)
    setError(null)
    setNotice(null)
    const formData = new FormData(event.currentTarget)
    const password = String(formData.get('password') ?? '')
    const confirmation = String(formData.get('confirmPassword') ?? '')
    if (password !== confirmation) {
      setError('Las contraseñas no coinciden.')
      setBusy(false)
      return
    }
    const strongPassword = password.length >= 8 && password.length <= 100 &&
      /[A-Z]/.test(password) && /[a-z]/.test(password) &&
      /\d/.test(password) && /[^A-Za-z0-9]/.test(password)
    if (!strongPassword) {
      setError('Usa 8–100 caracteres con mayúscula, minúscula, número y carácter especial.')
      setBusy(false)
      return
    }
    try {
      setNotice(await authService.resetPassword(token, password, confirmation))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo restablecer la contraseña.')
    } finally {
      setBusy(false)
    }
  }

  const isVerification = type === 'verify-email'
  const isReset = type === 'reset-password'
  const invalidLink = !token || (!isVerification && !isReset)

  return (
    <main className="auth-page">
      <div className="auth-topbar">
        <Link className="brand" href="/">
          <span className="brand-mark"><Icon name="monitor" size={19} /></span>
          <span>JRemote<span className="brand-dot">.</span></span>
        </Link>
        <Link className="text-button" href="/login">Iniciar sesión <Icon name="chevron" size={14} /></Link>
      </div>
      <section className="auth-card">
        <div className="auth-symbol"><Icon name={isVerification ? 'shield' : 'lock'} size={22} /></div>
        <div className="eyebrow">SEGURIDAD DE LA CUENTA</div>
        <h1>{isVerification ? 'Verificar correo' : isReset ? 'Nueva contraseña' : 'Enlace no válido'}<span className="title-period">.</span></h1>
        {invalidLink ? (
          <>
            <p>El enlace está incompleto o no corresponde a una acción reconocida.</p>
            <Link className="button button-secondary auth-submit" href="/login">Volver a iniciar sesión</Link>
          </>
        ) : isVerification ? (
          <>
            <p>Confirma la dirección de correo asociada a tu cuenta JRemote.</p>
            {error && <p className="auth-error" role="alert">{error}</p>}
            {notice && <p className="auth-notice" role="status">{notice}</p>}
            {!notice && <button className="button button-primary auth-submit" disabled={busy} onClick={() => void verifyEmail()}>
              {busy ? <><span className="spinner" /> Verificando…</> : <>Verificar correo <Icon name="check" size={16} /></>}
            </button>}
          </>
        ) : resetToken.loading ? (
          <p>Validando el enlace de recuperación…</p>
        ) : resetToken.error ? (
          <p className="auth-error" role="alert">{resetToken.error}</p>
        ) : !resetToken.data ? (
          <>
            <p className="auth-error" role="alert">El enlace de recuperación no es válido o ya expiró.</p>
            <Link className="button button-secondary auth-submit" href="/forgot-password">Solicitar otro enlace</Link>
          </>
        ) : (
          <>
            <p>Elige una contraseña nueva para tu cuenta.</p>
            <form className="auth-form" onSubmit={(event) => void resetPassword(event)}>
              <label htmlFor="new-password">Nueva contraseña</label>
              <input id="new-password" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={100} required disabled={busy} />
              <label htmlFor="new-password-confirm">Confirmar contraseña</label>
              <input id="new-password-confirm" name="confirmPassword" type="password" autoComplete="new-password" minLength={8} maxLength={100} required disabled={busy} />
              {error && <p className="auth-error" role="alert">{error}</p>}
              {notice && <p className="auth-notice" role="status">{notice}</p>}
              {!notice && <button className="button button-primary auth-submit" disabled={busy}>
                {busy ? <><span className="spinner" /> Guardando…</> : <>Guardar contraseña <Icon name="check" size={16} /></>}
              </button>}
            </form>
          </>
        )}
        {notice && <Link className="button button-secondary auth-submit" href="/login">Continuar al inicio de sesión</Link>}
      </section>
      <footer className="auth-footer">JRemote Web <span>·</span> Tu espacio, en cualquier lugar</footer>
    </main>
  )
}
