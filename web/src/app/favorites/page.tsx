import type { Metadata } from 'next'
import { DeviceManager } from '@/components/dashboard/DeviceManager'

export const metadata: Metadata = { title: 'Favoritos' }

export default function FavoritesPage(): React.JSX.Element {
  return <DeviceManager favoritesOnly />
}
