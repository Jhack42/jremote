'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useAppContext } from '@/components/providers/AppProviders'
import { Icon } from '@/components/ui/Icon'
import { authService } from '@/services'
import { isApiError } from '@/services/api-client'

interface LoginFormProps {
  oauthStatus?: string
  oauthError?: string
}

export function LoginForm({ oauthStatus, oauthError }: LoginFormProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [googleBusy, setGoogleBusy] = useState(false)
  const [verificationBusy, setVerificationBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [verificationEmail, setVerificationEmail] = useState('')
  const [verificationMessage, setVerificationMessage] = useState<string | null>(null)
  const router = useRouter()
  const { user, authReady, setUser, toast } = useAppContext()

  useEffect(() => {
    if (user) router.replace('/')
  }, [router, user])

  const signIn = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setError(null)
    const formData = new FormData(event.currentTarget)
    const email = String(formData.get('email') ?? '').trim()
    const password = String(formData.get('password') ?? '')
    if (!email || !password) {
      setError('Introduce tu correo y contraseña.')
      return
    }

    setBusy(true)
    try {
      const user = await authService.signIn(email, password)
      setUser(user)
      toast(`Bienvenido, ${user.name}.`, 'success')
      router.replace('/')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo iniciar sesión.')
      if (isApiError(cause) && cause.status === 403 && cause.message.toLowerCase().includes('verifica tu correo')) {
        setVerificationEmail(email)
      } else {
        setVerificationEmail('')
      }
    } finally {
      setBusy(false)
    }
  }

  const resendVerification = async (): Promise<void> => {
    setVerificationBusy(true)
    setVerificationMessage(null)
    try {
      setVerificationMessage(await authService.resendVerification(verificationEmail))
    } catch (cause) {
      setVerificationMessage(cause instanceof Error ? cause.message : 'No se pudo reenviar el correo.')
    } finally {
      setVerificationBusy(false)
    }
  }

  const startGoogleSignIn = async (): Promise<void> => {
    setGoogleBusy(true)
    setError(null)
    try {
      const authorizationUrl = await authService.getGoogleAuthorizationUrl()
      window.location.assign(authorizationUrl)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo iniciar Google OAuth.')
      setGoogleBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-topbar">
        <Link className="brand" href="/">
          <span className="brand-mark"><Icon name="monitor" size={19} /></span>
          <span>JRemote<span className="brand-dot">.</span></span>
        </Link>
        <Link className="text-button" href="/">Volver al inicio <Icon name="chevron" size={14} /></Link>
      </div>
      <section className="auth-card">
        <div className="auth-symbol"><Icon name="lock" size={22} /></div>
        <div className="eyebrow">ACCESO A TU ESPACIO</div>
        <h1>Iniciar sesión<span className="title-period">.</span></h1>
        <p>Usa tu cuenta del servidor JRemote para continuar.</p>
        {oauthStatus === 'success' && !authReady && <p className="auth-pending">Confirmando la sesión con el backend…</p>}
        {oauthStatus === 'success' && authReady && !user && <p className="auth-error" role="alert">Google regresó, pero el backend no confirmó una sesión activa.</p>}
        {oauthError && <p className="auth-error" role="alert">{oauthError}</p>}
        <form className="auth-form" onSubmit={(event) => void signIn(event)}>
          <label htmlFor="login-email">Correo electrónico</label>
          <input id="login-email" name="email" type="email" autoComplete="email" required disabled={busy} placeholder="tu@empresa.com" />
          <label htmlFor="login-password">Contraseña</label>
          <input id="login-password" name="password" type="password" autoComplete="current-password" required disabled={busy} placeholder="Tu contraseña" />
          {error && <p className="auth-error" role="alert">{error}</p>}
          {verificationEmail && (
            <div className="auth-pending">
              <span>El correo no está verificado.</span>
              <button type="button" className="text-button" disabled={verificationBusy} onClick={() => void resendVerification()}>
                {verificationBusy ? 'Enviando…' : 'Reenviar verificación'}
              </button>
              {verificationMessage && <span role="status">{verificationMessage}</span>}
            </div>
          )}
          <button className="button button-primary auth-submit" disabled={busy}>
            {busy ? <><span className="spinner" /> Verificando…</> : <>Continuar <Icon name="arrow" size={16} /></>}
          </button>
        </form>
        <button className="button button-secondary auth-submit" type="button" disabled={googleBusy || busy} onClick={() => void startGoogleSignIn()}>
          {googleBusy ? <><span className="spinner" /> Abriendo Google…</> : <>Continuar con Google</>}
        </button>
        <div className="auth-links">
          <Link className="text-button" href="/forgot-password">¿Olvidaste tu contraseña?</Link>
          <span>¿No tienes cuenta? <Link href="/register">Regístrate</Link></span>
        </div>
        <div className="auth-security"><Icon name="shield" size={15} /><span>La contraseña no se almacena en el navegador. La sesión debe ser gestionada por una cookie segura del servidor.</span></div>
        {!process.env.NEXT_PUBLIC_API_URL && <div className="auth-pending"><span className="status-dot warning" /> El backend no está configurado. Añade <code>NEXT_PUBLIC_API_URL</code> para habilitar el acceso.</div>}
      </section>
      <footer className="auth-footer">JRemote Web <span>·</span> Tu espacio, en cualquier lugar</footer>
    </main>
  )
}
