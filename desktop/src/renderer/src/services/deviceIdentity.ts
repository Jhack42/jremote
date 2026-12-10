import type { Device, LanDevice, LocalDeviceInfo } from '../types'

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

export function isDeviceOnLocalNetwork(device: Device, lanDevices: LanDevice[]): boolean {
  return lanDevices.some(
    (lanDevice) => lanDevice.status === 'online' && matchesLanDevice(device, lanDevice)
  )
}

export function findRegisteredDeviceForLanDevice(
  lanDevice: LanDevice,
  devices: Device[]
): Device | undefined {
  return devices.find((device) => matchesLanDevice(device, lanDevice))
}

function matchesLanDevice(device: Device, lanDevice: LanDevice): boolean {
  if (lanDevice.registeredDeviceId) {
    return device.id.toLowerCase() === lanDevice.registeredDeviceId.toLowerCase()
  }
  if (lanDevice.protocolVersion >= 3) return false
  const lanName = normalizeDeviceName(lanDevice.name)
  return [device.hostname, device.name].some(
    (name) => name && normalizeDeviceName(name) === lanName
  )
}

function normalizeDeviceName(name: string): string {
  return name.trim().toLocaleLowerCase()
}
