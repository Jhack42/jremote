import type { UpdateCheckResult } from '../types'

export class UpdateService {
  async check(): Promise<UpdateCheckResult> {
    if (!window.jremote)
      throw new Error(
        'La búsqueda de actualizaciones solo está disponible en la aplicación de escritorio.'
      )
    return window.jremote.checkForUpdates()
  }

  async download(): Promise<void> {
    if (!window.jremote)
      throw new Error(
        'La descarga de actualizaciones solo está disponible en la aplicación de escritorio.'
      )
    await window.jremote.downloadUpdate()
  }

  async install(): Promise<void> {
    if (!window.jremote)
      throw new Error(
        'La instalación de actualizaciones solo está disponible en la aplicación de escritorio.'
      )
    window.jremote.installUpdate()
  }
}
