import type { Metadata } from 'next'
import { EmailRedirectForm } from '@/components/auth/EmailRedirectForm'

export const metadata: Metadata = { title: 'Verificación de cuenta' }

type EmailRedirectPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function EmailRedirectPage({ searchParams }: EmailRedirectPageProps): Promise<React.JSX.Element> {
  const params = await searchParams
  const type = typeof params.type === 'string' ? params.type : null
  const token = typeof params.token === 'string' ? params.token : null
  return <EmailRedirectForm type={type} token={token} />
}
