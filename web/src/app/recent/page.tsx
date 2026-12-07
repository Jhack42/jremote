import type { Metadata } from 'next'
import { ConnectionHistory } from '@/components/dashboard/ConnectionHistory'

export const metadata: Metadata = { title: 'Conexiones recientes' }

export default function RecentPage(): React.JSX.Element {
  return <ConnectionHistory />
}
