import { useEffect, useState } from 'react'
import type { Device } from '../types'
import { wallpaperUpdatedEventName } from '../services/wallpaperEvents'
import { DeviceOsIcon } from './DeviceOsIcon'
import { Icon } from './Icon'

interface DeviceOsVisualProps {
  device: Device
  wallpaperDeviceId?: string
  wallpaperOverride?: string | null
  showWallpaper?: boolean
  variant?: 'thumbnail' | 'cover'
}

export function DeviceOsVisual({
  device,
  wallpaperDeviceId,
  wallpaperOverride,
  showWallpaper = true,
  variant = 'thumbnail'
}: DeviceOsVisualProps): React.JSX.Element {
  const [wallpaper, setWallpaper] = useState<string | null>(null)
  const displayedWallpaper =
    wallpaperOverride !== undefined ? wallpaperOverride : showWallpaper ? wallpaper : null
  const cacheDeviceId = wallpaperDeviceId ?? device.id

  useEffect(() => {
    let active = true
    let requestId = 0
    if (wallpaperOverride !== undefined || !showWallpaper || !window.jremote) return

    const loadWallpaper = (): void => {
      const currentRequestId = ++requestId
      void window.jremote
        ?.loadWallpaper(cacheDeviceId)
        .then((image) => {
          if (active && currentRequestId === requestId) setWallpaper(image)
        })
        .catch((error: unknown) => {
          if (active && currentRequestId === requestId) {
            console.warn(`[JRemote Desktop] No se pudo cargar el fondo de ${device.name}.`, error)
          }
        })
    }

    const handleWallpaperUpdate = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail === cacheDeviceId) loadWallpaper()
    }

    loadWallpaper()
    window.addEventListener(wallpaperUpdatedEventName, handleWallpaperUpdate)

    return () => {
      active = false
      window.removeEventListener(wallpaperUpdatedEventName, handleWallpaperUpdate)
    }
  }, [cacheDeviceId, device.name, showWallpaper, wallpaperOverride])

  if (variant === 'thumbnail') {
    if (!displayedWallpaper) {
      return (
        <DeviceOsIcon
          operatingSystem={device.operatingSystem}
          name={device.name}
          osVersion={device.osVersion}
        />
      )
    }

    return (
      <div className="device-wallpaper-thumbnail">
        <img
          src={`data:image/jpeg;base64,${displayedWallpaper}`}
          alt={`Fondo de pantalla de ${device.name}`}
        />
        <div className="device-wallpaper-badge">
          <DeviceOsIcon
            operatingSystem={device.operatingSystem}
            name={device.name}
            osVersion={device.osVersion}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 overflow-hidden bg-[var(--surface-raised)]">
      {displayedWallpaper ? (
        <img
          className="h-full w-full object-cover"
          src={`data:image/jpeg;base64,${displayedWallpaper}`}
          alt={`Fondo de pantalla de ${device.name}`}
        />
      ) : (
        <div className="grid h-full w-full place-items-center bg-gradient-to-br from-zinc-800 to-zinc-950">
          <Icon name="monitor" size={40} className="text-zinc-500" />
        </div>
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-black/10" />
      <div className="absolute bottom-3 right-3 rounded-xl border border-white/10 bg-black/55 p-1.5 shadow-lg backdrop-blur">
        <DeviceOsIcon
          operatingSystem={device.operatingSystem}
          name={device.name}
          osVersion={device.osVersion}
          className="!m-0 !h-9 !w-9 !flex-none"
        />
      </div>
    </div>
  )
}
