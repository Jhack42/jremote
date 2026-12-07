import type { Metadata } from 'next'
import { SettingsCenter } from '@/components/dashboard/SettingsCenter'

export const metadata: Metadata = { title: 'Configuración' }

export default function SettingsPage(): React.JSX.Element {
  return <SettingsCenter />
}
