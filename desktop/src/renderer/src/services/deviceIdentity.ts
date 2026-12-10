import type { Device, LocalDeviceInfo } from '../types'

export function findCurrentDevice(
  devices: Device[],
  localDevice: LocalDeviceInfo | null
): Device | undefined {
  return (
    devices.find((device) => device.status === 'online' && isCurrentDevice(device, localDevice)) ??
    devices.find((device) => isCurrentDevice(device, localDevice))
  )
}

export function isCurrentDevice(device: Device, localDevice: LocalDeviceInfo | null): boolean {
  if (!localDevice || device.operatingSystem !== localDevice.operatingSystem) return false

  const localName = normalizeDeviceName(localDevice.name)
  const registeredHostname = device.hostname?.trim()
  return normalizeDeviceName(registeredHostname || device.name) === localName
}

function normalizeDeviceName(name: string): string {
  return name.trim().toLocaleLowerCase()
}
