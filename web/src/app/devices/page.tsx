import type { Metadata } from 'next'
import { DeviceManager } from '@/components/dashboard/DeviceManager'

export const metadata: Metadata = { title: 'Dispositivos' }

export default function DevicesPage(): React.JSX.Element {
  return <DeviceManager />
}
