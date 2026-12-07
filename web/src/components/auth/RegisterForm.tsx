'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { authService } from '@/services'
import { Icon } from '@/components/ui/Icon'

export function RegisterForm(): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const register = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setError(null)
    setNotice(null)
    const formData = new FormData(event.currentTarget)
    const username = String(formData.get('username') ?? '').trim()
    const email = String(formData.get('email') ?? '').trim()
    const password = String(formData.get('password') ?? '')
    const confirmation = String(formData.get('confirmPassword') ?? '')

    if (username.length < 3 || username.length > 50 || !/^[a-zA-Z0-9_]+$/.test(username)) {
      setError('El usuario debe tener 3–50 caracteres: letras, números o guion bajo.')
      return
    }
    if (password.length < 6 || password.length > 100) {
      setError('La contraseña debe tener entre 6 y 100 caracteres.')
      return
    }
    if (password !== confirmation) {
      setError('Las contraseñas no coinciden.')
      return
    }

    setBusy(true)
    try {
      const result = await authService.register(username, email, password)
      setNotice(result.emailSent
        ? `${result.message} Revisa tu correo para verificar la cuenta.`
        : `${result.message} El backend no confirmó el envío del correo; contacta al administrador.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo completar el registro.')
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
        <Link className="text-button" href="/login">Ya tengo cuenta <Icon name="chevron" size={14} /></Link>
      </div>
      <section className="auth-card">
        <div className="auth-symbol"><Icon name="user" size={22} /></div>
        <div className="eyebrow">CUENTA JREMOTE</div>
        <h1>Crear cuenta<span className="title-period">.</span></h1>
        <p>El backend enviará un correo para verificar tu dirección.</p>
        <form className="auth-form" onSubmit={(event) => void register(event)}>
          <label htmlFor="register-username">Nombre de usuario</label>
          <input id="register-username" name="username" autoComplete="username" minLength={3} maxLength={50} pattern="[a-zA-Z0-9_]+" required disabled={busy} />
          <label htmlFor="register-email">Correo electrónico</label>
          <input id="register-email" name="email" type="email" autoComplete="email" required disabled={busy} />
          <label htmlFor="register-password">Contraseña</label>
          <input id="register-password" name="password" type="password" autoComplete="new-password" minLength={6} maxLength={100} required disabled={busy} />
          <label htmlFor="register-confirm">Confirmar contraseña</label>
          <input id="register-confirm" name="confirmPassword" type="password" autoComplete="new-password" minLength={6} maxLength={100} required disabled={busy} />
          <label className="auth-terms">
            <input name="terms" type="checkbox" required disabled={busy} />
            <span>Acepto los términos y condiciones.</span>
          </label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          {notice && <p className="auth-notice" role="status">{notice}</p>}
          <button className="button button-primary auth-submit" disabled={busy}>
            {busy ? <><span className="spinner" /> Creando cuenta…</> : <>Crear cuenta <Icon name="arrow" size={16} /></>}
          </button>
        </form>
        <div className="auth-security"><Icon name="shield" size={15} /><span>La contraseña se envía por HTTPS al backend y no se conserva en el navegador.</span></div>
      </section>
      <footer className="auth-footer">JRemote Web <span>·</span> Tu espacio, en cualquier lugar</footer>
    </main>
  )
}
