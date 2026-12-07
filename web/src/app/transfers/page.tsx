import type { Metadata } from 'next'
import { TransferCenter } from '@/components/dashboard/TransferCenter'

export const metadata: Metadata = { title: 'Transferencias' }

export default function TransfersPage(): React.JSX.Element {
  return <TransferCenter />
}
