import { useEffect, useState } from 'react'
import type { Device } from '../types'
import { DeviceOsIcon } from './DeviceOsIcon'

interface DeviceOsVisualProps {
  device: Device
}

export function DeviceOsVisual({ device }: DeviceOsVisualProps): React.JSX.Element {
  const [wallpaper, setWallpaper] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setWallpaper(null)
    if (!window.jremote) return

    void window.jremote
      .loadWallpaper(device.id)
      .then((image) => {
        if (active) setWallpaper(image)
      })
      .catch((error: unknown) => {
        if (active) {
          console.warn(`[JRemote Desktop] No se pudo cargar el fondo de ${device.name}.`, error)
        }
      })

    return () => {
      active = false
    }
  }, [device.id, device.name])

  if (!wallpaper) {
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
      <img src={`data:image/jpeg;base64,${wallpaper}`} alt={`Fondo de pantalla de ${device.name}`} />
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
