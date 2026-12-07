'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { authService } from '@/services'
import { Icon } from '@/components/ui/Icon'

export function ForgotPasswordForm(): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const requestReset = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setError(null)
    setNotice(null)
    const formData = new FormData(event.currentTarget)
    const email = String(formData.get('email') ?? '').trim()
    setBusy(true)
    try {
      setNotice(await authService.requestPasswordReset(email))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo solicitar la recuperación.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-topbar">
        <Link className="brand" href="/">
          <span className="brand-mark"><Icon name="monitor" size={19} /></span>
          <span>JRemote<span className="brand-dot">.</span></span>
        </Link>
        <Link className="text-button" href="/login">Volver a iniciar sesión <Icon name="chevron" size={14} /></Link>
      </div>
      <section className="auth-card">
        <div className="auth-symbol"><Icon name="lock" size={22} /></div>
        <div className="eyebrow">RECUPERACIÓN DE CUENTA</div>
        <h1>Restablecer contraseña<span className="title-period">.</span></h1>
        <p>El backend enviará un enlace temporal si la cuenta puede recuperarse.</p>
        <form className="auth-form" onSubmit={(event) => void requestReset(event)}>
          <label htmlFor="reset-email">Correo electrónico</label>
          <input id="reset-email" name="email" type="email" autoComplete="email" required disabled={busy} />
          {error && <p className="auth-error" role="alert">{error}</p>}
          {notice && <p className="auth-notice" role="status">{notice}</p>}
          <button className="button button-primary auth-submit" disabled={busy}>
            {busy ? <><span className="spinner" /> Enviando…</> : <>Enviar enlace <Icon name="arrow" size={16} /></>}
          </button>
        </form>
        <div className="auth-security"><Icon name="shield" size={15} /><span>El enlace expira según la política del servidor. No compartas el token de recuperación.</span></div>
      </section>
      <footer className="auth-footer">JRemote Web <span>·</span> Tu espacio, en cualquier lugar</footer>
    </main>
  )
}
