export const wallpaperUpdatedEventName = 'jremote:wallpaper-updated'

export function notifyWallpaperUpdated(deviceId: string): void {
  window.dispatchEvent(new CustomEvent(wallpaperUpdatedEventName, { detail: deviceId }))
}
