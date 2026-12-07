import type { Metadata } from 'next'
import { LoginForm } from '@/components/auth/LoginForm'

export const metadata: Metadata = { title: 'Iniciar sesión' }

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function LoginPage({ searchParams }: LoginPageProps): Promise<React.JSX.Element> {
  const params = await searchParams
  const oauthStatus = typeof params.oauth === 'string' ? params.oauth : undefined
  const oauthError = typeof params.error === 'string' ? params.error : undefined
  return <LoginForm oauthStatus={oauthStatus} oauthError={oauthError} />
}
