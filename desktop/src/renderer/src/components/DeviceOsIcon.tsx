import ubuntuIcon from '../../../../resources/icon/linux_distribucion_ubuntu.webp'
import linuxIcon from '../../../../resources/icon/linux.png'
import windows11Icon from '../../../../resources/icon/windows-11.png'
import windows10Icon from '../../../../resources/icon/winsows-10.png'
import type { Device } from '../types'

interface DeviceOsIconProps {
  operatingSystem: Device['operatingSystem']
  name?: string
  osVersion?: string | null
  className?: string
}

const osGlyph: Record<Device['operatingSystem'], string> = {
  Windows: '⊞',
  macOS: '⌘',
  Linux: '⌁',
  Unknown: '◉'
}

export function DeviceOsIcon({
  operatingSystem,
  name = '',
  osVersion,
  className = ''
}: DeviceOsIconProps): React.JSX.Element {
  const details = `${name} ${osVersion ?? ''}`.toLowerCase()
  const image =
    operatingSystem === 'Windows'
      ? /\bwindows\s*10\b|\bwin\s*10\b|\b19\d{3}\b/.test(details)
        ? windows10Icon
        : windows11Icon
      : operatingSystem === 'Linux'
        ? /\bubuntu\b/.test(details)
          ? ubuntuIcon
          : linuxIcon
        : null

  return (
    <div
      className={`device-glyph ${operatingSystem.toLowerCase()} ${className}`}
      aria-hidden="true"
    >
      {image ? <img className="device-os-image" src={image} alt="" /> : osGlyph[operatingSystem]}
    </div>
  )
}
