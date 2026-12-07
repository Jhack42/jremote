import type { Device } from '@/types/domain'
import { apiRequest } from './api-client'
import {
  parseFavoriteMutation,
  parseJRemoteFavoriteList,
  toDevice
} from './jremote-mappers'

export const favoritesService = {
  async list(): Promise<Device[]> {
    const response = await apiRequest('/api/jremote/favorites')
    return parseJRemoteFavoriteList(response)
      .map(({ device }) => toDevice(device, true))
  },

  async setFavorite(publicId: string, favorite: boolean): Promise<void> {
    const path = `/api/jremote/favorites/${encodeURIComponent(publicId)}`
    if (favorite) {
      const response = await apiRequest(path, { method: 'POST' })
      parseFavoriteMutation(response)
      return
    }

    const response = await apiRequest(path, { method: 'DELETE' })
    if (response !== null) {
      throw new Error('El backend devolvió una respuesta inesperada al quitar el favorito.')
    }
  }
}
