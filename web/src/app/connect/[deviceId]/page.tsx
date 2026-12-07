import type { Metadata } from 'next'
import { RemoteSessionView } from '@/components/connections/RemoteSessionView'

export const metadata: Metadata = { title: 'Sesión remota' }

export default async function ConnectPage({
  params,
  searchParams
}: PageProps<'/connect/[deviceId]'>): Promise<React.JSX.Element> {
  const [{ deviceId }, query] = await Promise.all([params, searchParams])
  const sessionId = typeof query.sessionId === 'string' ? query.sessionId : null
  return <RemoteSessionView deviceId={deviceId} sessionId={sessionId} />
}
