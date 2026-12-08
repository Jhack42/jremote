import type { UpdateInstallResult, UpdateState } from '../types'

export class UpdateService {
  async getState(): Promise<UpdateState> {
    if (!window.jremote)
      throw new Error('El actualizador solo está disponible en la aplicación de escritorio.')
    return window.jremote.getUpdateState()
  }

  onState(listener: (state: UpdateState) => void): () => void {
    if (!window.jremote)
      throw new Error('El actualizador solo está disponible en la aplicación de escritorio.')
    return window.jremote.onUpdateState(listener)
  }

  async check(): Promise<UpdateState> {
    if (!window.jremote)
      throw new Error('El actualizador solo está disponible en la aplicación de escritorio.')
    return window.jremote.checkForUpdates()
  }

  async download(): Promise<void> {
    if (!window.jremote)
      throw new Error(
        'La descarga de actualizaciones solo está disponible en la aplicación de escritorio.'
      )
    await window.jremote.downloadUpdate()
  }

  async install(allowActiveSessions: boolean): Promise<UpdateInstallResult> {
    if (!window.jremote)
      throw new Error(
        'La instalación de actualizaciones solo está disponible en la aplicación de escritorio.'
      )
    return window.jremote.installUpdate(allowActiveSessions)
  }
}
