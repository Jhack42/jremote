import { useState } from 'react'
import type { FormEvent } from 'react'
import { Icon } from '../components/Icon'
import { BackendOfflineBanner } from '../components/BackendOfflineBanner'

interface SignInPageProps {
  busy: boolean
  error: string | null
  backendAvailable: boolean
  backendError: string | null
  onSignIn: (email: string, password: string) => Promise<void>
  onGoogleSignIn: () => Promise<void>
  modal?: boolean
  onClose?: () => void
}

export function SignInPage({
  busy,
  error,
  backendAvailable,
  backendError,
  onSignIn,
  onGoogleSignIn,
  modal = false,
  onClose
}: SignInPageProps): React.JSX.Element {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    void onSignIn(email.trim(), password)
  }

  return (
    <main className={`auth-page ${modal ? 'auth-page-modal' : ''}`}>
      {!backendAvailable && <BackendOfflineBanner hasSavedSession={false} detail={backendError} />}
      <section className="auth-card panel">
        {onClose && (
          <button
            type="button"
            className="icon-button auth-modal-close"
            aria-label="Cerrar inicio de sesión"
            title="Cerrar"
            onClick={onClose}
          >
            <Icon name="close" size={17} />
          </button>
        )}
        <div className="brand auth-brand">
          <span className="brand-mark">
            <Icon name="monitor" size={19} />
          </span>
          <span>
            JRemote<span className="brand-dot">.</span>
          </span>
        </div>
        <div className="eyebrow">ACCESO A TU CUENTA</div>
        <h1>Iniciar sesión</h1>
        <p className="page-subtitle">Conéctate a tus dispositivos usando tu cuenta JRemote.</p>
        <form onSubmit={submit}>
          <label className="field-label" htmlFor="account-email">
            Correo electrónico
          </label>
          <input
            id="account-email"
            className="text-input"
            type="email"
            autoComplete="username"
            required
            autoFocus
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={busy}
          />
          <label className="field-label auth-password-label" htmlFor="account-password">
            Contraseña
          </label>
          <input
            id="account-password"
            className="text-input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
          />
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
          <button className="button button-primary auth-submit" disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" /> Conectando…
              </>
            ) : (
              <>
                Iniciar sesión <Icon name="arrow" size={16} />
              </>
            )}
          </button>
        </form>
        <button
          type="button"
          className="button button-secondary auth-submit"
          onClick={() => void onGoogleSignIn()}
          disabled={busy}
        >
          <Icon name="globe" size={16} />
          Continuar con Google
        </button>
        <p className="auth-note">La sesión se valida de forma segura con el backend JRemote.</p>
      </section>
    </main>
  )
}
